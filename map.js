// Real map behind the sheet: OpenStreetMap data (tiles from OpenFreeMap, free, no key),
// recoloured dark to match RoadTrack. If the container has data-route, that route replays
// along real roads with a car, like trip replay in the app.
// If it can't load, the area just stays plain dark.
(function () {
    const el = document.getElementById("map");
    if (!el || !window.maplibregl) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const routeURL = el.dataset.route;

    const map = new maplibregl.Map({
        container: el,
        style: "https://tiles.openfreemap.org/styles/positron",
        center: [-1.62, 53.36],   // Peak District
        zoom: 10.3,
        interactive: false,
        attributionControl: false,
        fadeDuration: 0,
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

    // ── Dark recolour, close to Apple Maps' dark mode ──
    function darken() {
        for (const layer of map.getStyle().layers) {
            const id = layer.id;
            try {
                if (layer.type === "background") {
                    map.setPaintProperty(id, "background-color", "#0d1013");
                } else if (layer.type === "fill") {
                    const color =
                        /water/.test(id) ? "#0f1c29" :
                        /park|wood|forest|grass|landcover|national/.test(id) ? "#121b17" :
                        /building/.test(id) ? "#171a1f" : "#111418";
                    map.setPaintProperty(id, "fill-color", color);
                    map.setPaintProperty(id, "fill-opacity", 1);
                } else if (layer.type === "fill-extrusion") {
                    map.setPaintProperty(id, "fill-extrusion-color", "#171a1f");
                } else if (layer.type === "line") {
                    const color =
                        /water|river|stream|canal/.test(id) ? "#15283b" :
                        /motorway|trunk/.test(id) ? "#5a4a2c" :
                        /primary|secondary|major/.test(id) ? "#343b47" :
                        /rail/.test(id) ? "#24272d" :
                        /boundary|admin/.test(id) ? "#2b2b33" : "#232831";
                    map.setPaintProperty(id, "line-color", color);
                } else if (layer.type === "symbol") {
                    map.setPaintProperty(id, "text-color", /water/.test(id) ? "#4d6c8c" : "#8e8e96");
                    map.setPaintProperty(id, "text-halo-color", "#0b0d10");
                    map.setPaintProperty(id, "text-halo-width", 1.2);
                    map.setPaintProperty(id, "icon-opacity", 0.5);
                }
            } catch (_) { /* property doesn't apply to this layer */ }
        }
    }

    // Leave room for the floating controls at the top and the sheet at the bottom
    function padding() {
        const phone = window.innerWidth < 560;
        return { top: 90, bottom: phone ? 190 : 230, left: phone ? 30 : 80, right: phone ? 30 : 80 };
    }

    function line(coords) {
        return { type: "Feature", geometry: { type: "LineString", coordinates: coords } };
    }

    function pin(className) {
        const div = document.createElement("div");
        div.className = "pin " + className;
        return div;
    }

    // Distance in metres between two [lon, lat] points (good enough at this scale)
    function metres(a, b) {
        const rad = Math.PI / 180;
        const x = (b[0] - a[0]) * rad * Math.cos(((a[1] + b[1]) / 2) * rad);
        const y = (b[1] - a[1]) * rad;
        return Math.hypot(x, y) * 6371000;
    }

    map.on("load", async () => {
        darken();
        el.classList.add("loaded");
        if (!routeURL) return;

        let coords;
        try {
            const response = await fetch(routeURL);
            const data = await response.json();
            coords = data.routes[0].geometry.coordinates;   // OSRM route response
        } catch (_) {
            return;   // no route file: just show the map
        }

        const bounds = coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
        map.fitBounds(bounds, { padding: padding(), duration: 0 });
        window.addEventListener("resize", () => map.fitBounds(bounds, { padding: padding(), duration: 0 }));

        const lineLayout = { "line-cap": "round", "line-join": "round" };
        map.addSource("route-full", { type: "geojson", data: line(coords) });
        map.addLayer({ id: "route-full", type: "line", source: "route-full", layout: lineLayout,
                       paint: { "line-color": "rgba(255,255,255,0.22)", "line-width": 6 } });
        map.addSource("route-done", { type: "geojson", data: line([coords[0], coords[0]]) });
        map.addLayer({ id: "route-done", type: "line", source: "route-done", layout: lineLayout,
                       paint: { "line-color": "#0a84ff", "line-width": 6 } });

        new maplibregl.Marker({ element: pin("start") }).setLngLat(coords[0]).addTo(map);
        new maplibregl.Marker({ element: pin("end") }).setLngLat(coords[coords.length - 1]).addTo(map);
        const car = new maplibregl.Marker({ element: pin("car") }).setLngLat(coords[0]).addTo(map);

        // Cumulative distance along the route, so the car moves at a steady speed
        const along = [0];
        for (let i = 1; i < coords.length; i++) along.push(along[i - 1] + metres(coords[i - 1], coords[i]));
        const total = along[along.length - 1];

        function positionAt(distance) {
            let i = 1;
            while (i < along.length - 1 && along[i] < distance) i++;
            const segment = along[i] - along[i - 1] || 1;
            const t = Math.min(Math.max((distance - along[i - 1]) / segment, 0), 1);
            const a = coords[i - 1], b = coords[i];
            const point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            return { point, done: coords.slice(0, i).concat([point]) };
        }

        if (reduceMotion) {
            map.getSource("route-done").setData(line(coords));
            car.setLngLat(coords[coords.length - 1]);
            return;
        }

        const DRIVE_MS = 9000, HOLD_MS = 2500;
        let start = null;
        function frame(now) {
            if (start === null) start = now;
            const elapsed = (now - start) % (DRIVE_MS + HOLD_MS);
            const progress = Math.min(elapsed / DRIVE_MS, 1);
            const eased = progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
            const { point, done } = positionAt(eased * total);
            map.getSource("route-done").setData(line(done));
            car.setLngLat(point);
            requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
    });
})();
