# Trailframe — GPX Map Studio

A standalone HTML, CSS, and JavaScript app for displaying GPX tracks on an OpenStreetMap map and downloading a transparent PNG route graphic.

## Run

Serve this directory with a local static server, for example:

```sh
python -m http.server 8000
```

Open `http://localhost:8000`. An internet connection is required for Leaflet and OSM tiles.

## Features

- Select or drag and drop multiple GPX files (up to 20 MB and 250,000 valid points per file). Routes can be removed individually or cleared together.
- Convert `.kmz`, `.kml`, and `.zip` files in your browser. Review point, line, and polygon-boundary features on the map, choose GPX tracks or routes, include point placemarks as waypoints, and optionally export polygon boundaries as tracks. Each KML document becomes a separate `.gpx` inside one downloaded ZIP. Inputs are processed locally and limited to 20 MB each; 7z and server-side processing are not supported. Compressed KMZ/ZIP requires browser `DecompressionStream` support.
- See all track paths, start and finish markers, combined distance, total track point count, and available elevation gain on OSM.
- Fit the map view to the imported route.
- Download a transparent-background PNG of the route. Choose from 9 aspect ratios and listed standard resolutions, set line color and width, and optionally include start/finish dots.

The PNG is rendered directly onto a cleared canvas, so it contains the route graphic but **not** the OSM basemap. When multiple GPX files are loaded, all routes share the same transparent PNG export and fit together in the preview. Coordinates are projected to Web Mercator metres on both axes before fitting, preserving the track's shape and orientation. This keeps the image alpha-transparent and avoids embedding external map tiles. Start/finish dots are optional. The interactive map shows attribution to OpenStreetMap contributors; the public OSM tile endpoint is for development and is not an unlimited production CDN.
