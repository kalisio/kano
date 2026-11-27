// Commands exposed by Kano, eg as MCP tools through the Kalisio MCP hub.
// They are described as data so that they are shared by the server, which lists and validates them,
// and the client which executes them as all of them target the Kano client opened by the user.
// Names are the ones of the underlying activity methods, eg 'showLayer', the target activity being an input.

const activityProperty = {
  type: 'string',
  enum: ['map', 'globe'],
  default: 'map',
  description: 'Target activity: "map" for the 2D map (default) or "globe" for the 3D globe.'
}
const layerNameProperty = {
  type: 'string',
  minLength: 1,
  description: 'Name of the layer as listed by getLayers.'
}
const geoJsonProperty = {
  type: 'object',
  description: 'GeoJSON Feature or FeatureCollection.'
}

function defineActivityCommand (name, description, effects = 'write', properties = {}, required = []) {
  return {
    name,
    description,
    effects,
    target: 'client',
    inputSchema: {
      type: 'object',
      properties: Object.assign({}, properties, { activity: activityProperty }),
      required
    }
  }
}

function defineLayerCommand (name, description, effects = 'write') {
  return defineActivityCommand(name, description, effects, { name: layerNameProperty }, ['name'])
}

function defineTimeCommand (name, description, effects = 'write', properties = {}, required = []) {
  return {
    name,
    description,
    effects,
    target: 'client',
    inputSchema: { type: 'object', properties, required }
  }
}

export const commands = [
  defineActivityCommand('switchActivity', 'Display the 2D map or the 3D globe in Kano.'),
  defineActivityCommand('getLayers', 'List the layers available in Kano (name, label, type, category, etc.). ' +
    'Use the layer name returned here as input of the other layer commands.', 'read', {
    filter: { type: 'object', description: 'Optional MongoDB-like filter on layer properties, e.g. { "type": "OverlayLayer" }.' }
  }),
  defineLayerCommand('isLayerVisible', 'Check whether a layer is currently displayed.', 'read'),
  defineLayerCommand('showLayer', 'Display a layer.'),
  defineLayerCommand('hideLayer', 'Hide a layer.'),
  defineLayerCommand('zoomToLayer', 'Zoom to the extent of a layer.'),
  defineLayerCommand('removeLayer', 'Remove a layer, typically one previously added with addGeoJsonLayer.', 'destructive'),
  defineActivityCommand('addGeoJsonLayer', 'Add a new layer displaying GeoJSON data (a Feature or a FeatureCollection). ' +
    'Features can be styled using simplestyle-spec properties (e.g. "marker-color", "stroke", "fill").', 'write', {
    name: { type: 'string', minLength: 1, description: 'Name of the new layer, must be unique.' },
    geoJson: geoJsonProperty,
    description: { type: 'string', description: 'Optional description of the layer.' },
    zoom: { type: 'boolean', default: true, description: 'Zoom to the layer once added.' }
  }, ['name', 'geoJson']),
  defineActivityCommand('updateLayer', 'Update the GeoJSON data of a layer previously added with addGeoJsonLayer.', 'write', {
    name: layerNameProperty,
    geoJson: geoJsonProperty,
    replace: { type: 'boolean', default: true, description: 'Replace all existing features (default) or merge with them.' }
  }, ['name', 'geoJson']),
  defineActivityCommand('zoomToBBox', 'Zoom to a bounding box.', 'write', {
    bbox: {
      type: 'array',
      items: { type: 'number' },
      minItems: 4,
      maxItems: 4,
      description: 'Bounding box as [minLongitude, minLatitude, maxLongitude, maxLatitude] in WGS84 degrees.'
    }
  }, ['bbox']),
  defineActivityCommand('center', 'Center on a location. Use zoomLevel for the 2D map and altitude (meters) for the 3D globe.', 'write', {
    longitude: { type: 'number', minimum: -180, maximum: 180, description: 'Longitude in WGS84 degrees.' },
    latitude: { type: 'number', minimum: -90, maximum: 90, description: 'Latitude in WGS84 degrees.' },
    zoomLevel: { type: 'number', minimum: 0, maximum: 22, description: '2D map zoom level, defaults to the current one.' },
    altitude: { type: 'number', exclusiveMinimum: 0, description: '3D globe camera altitude in meters, defaults to the current one.' }
  }, ['longitude', 'latitude']),
  defineActivityCommand('getCenter', 'Retrieve the current center: longitude, latitude and zoom level (2D map) or altitude (3D globe).', 'read'),
  defineActivityCommand('getBounds', 'Retrieve the current bounds as [[south, west], [north, east]] in WGS84 degrees.', 'read'),
  defineActivityCommand('loadContext', 'Restore a context (also called a view or project) saved in the catalog: ' +
    'it sets the extent and the displayed layers.', 'write', {
    context: { type: 'string', minLength: 1, description: 'Name or ID of the context.' }
  }, ['context']),
  defineTimeCommand('getCurrentTime', 'Retrieve the current time selected in Kano timeline, as an ISO 8601 UTC string.', 'read'),
  defineTimeCommand('setCurrentTime', 'Set the current time of Kano timeline, used by time-based layers (weather forecasts, observations, etc.). ' +
    'This stops realtime mode.', 'write', {
    time: { type: 'string', format: 'date-time', description: 'ISO 8601 date/time, e.g. 2026-11-21T12:00:00Z.' }
  }, ['time']),
  defineTimeCommand('isRealtime', 'Check whether realtime mode, in which the current time follows the actual time, is active.', 'read'),
  defineTimeCommand('startRealtime', 'Enable realtime mode, in which the current time follows the actual time.'),
  defineTimeCommand('stopRealtime', 'Disable realtime mode, the current time then stays fixed.')
]
