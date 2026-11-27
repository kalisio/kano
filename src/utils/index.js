import _ from 'lodash'
import logger from 'loglevel'
import postRobot from 'post-robot'
import L from 'leaflet'
import { Time } from '@kalisio/kdk/core.client'
import { Router } from '../router'

export function getItems (hook) {
  const items = (hook.type === 'before' ? hook.data : hook.result)
  return items && (hook.method === 'find' ? items.data || items : items)
}

export function replaceItems (hook, items) {
  if (hook.type === 'before') {
    hook.data = items
  } else if (hook.method === 'find' && hook.result && hook.result.data) {
    hook.result.data = Array.isArray(items) ? items : [items]
  } else {
    hook.result = items
  }
}

function getEmbedComponent (route) {
  return _.get(route, 'instances.default')
}

// The router registers the component instance before its async setup has been resolved,
// its methods (eg from mixins) are only available once it has been mounted
function isEmbedComponentReady (component) {
  return Boolean(component && _.get(component, '$.isMounted'))
}

function getEmbedRoute (route) {
  // The route component information is only available in the matched ones,
  // and is the last one to be matched in hierarchy
  const matched = _.get(route, 'matched', [])
  return (matched.length ? matched[matched.length - 1] : null)
}

async function callEmbedMethod (route, data) {
  // The event payload contains the name of the method to be called as well as its arguments
  const method = (data ? data.command : undefined)
  let result
  if (method) {
    const component = getEmbedComponent(route)
    if (component && (typeof _.get(component, method) === 'function')) {
      result = (Array.isArray(data.args)
        ? await _.get(component, method)(...data.args)
        : await _.get(component, method)(data.args))
    }
  }
  return result
}

function getEmbedProperty (route, data) {
  // The event payload contains the name of the property to be retrieved
  const property = (data ? data.property : undefined)
  let result
  if (property) {
    const component = getEmbedComponent(route)
    if (component && _.has(component, property)) {
      result = _.get(component, property)
    }
  }
  return result
}

// Name of the routes exposing an embed API
const embedRoutes = new Set()
// Delay to wait for a route component to be ready after a route change
const EMBED_ROUTE_TIMEOUT = 10000

// Retrieve the route name matching an activity name, eg 'map' => 'map-activity'
// This is for backward compatibility because at some point we have changed route naming
// in order to make activities configurable (see https://github.com/kalisio/kano/issues/154)
export function getEmbedRouteName (activity) {
  if (embedRoutes.has(activity)) return activity
  if (embedRoutes.has(`${activity}-activity`)) return `${activity}-activity`
}

async function waitForEmbedRoute (router, routeName) {
  const startTime = Date.now()
  let route = getEmbedRoute(router.currentRoute.value)
  // Need to wait until route has really changed, component has been initialized, etc.
  while (!route || (route.name !== routeName) || !isEmbedComponentReady(getEmbedComponent(route))) {
    if ((Date.now() - startTime) > EMBED_ROUTE_TIMEOUT) throw new Error(`Cannot activate route ${routeName}`)
    await new Promise(resolve => setTimeout(resolve, 100))
    route = getEmbedRoute(router.currentRoute.value)
  }
  return route
}

// Call component methods or retrieve component properties on a given route,
// if the current route is not the target one the new route is pushed first.
// Used by the iframe API (post-robot) as well as by remote commands (e.g. MCP bridge).
export async function executeEmbedCommand (routeName, data) {
  const router = Router.get()
  let route = getEmbedRoute(router.currentRoute.value)
  // If event received but the current route does not match the new route is pushed first
  if (!route || (route.name !== routeName)) {
    // Take care that we might be on a sub-route so that a reset to the parent route is not relevent
    // eg feature edition on the map (see https://github.com/kalisio/kano/issues/339)
    const childRoute = _.find(_.get(router.currentRoute.value, 'matched', []), { name: routeName })
    if (!childRoute) {
      await router.push({ name: routeName, query: Object.assign({}, _.get(route, 'query')) })
      route = await waitForEmbedRoute(router, routeName)
    } else {
      // In this case, the component we target is actually the one of the parent route, not the child one
      route = childRoute
    }
  } else if (!isEmbedComponentReady(getEmbedComponent(route))) {
    // The target route is the current one but its component might still be initializing, eg on page load
    route = await waitForEmbedRoute(router, routeName)
  }
  // If no payload this was just a route change
  if (!data) return
  return (data.command ? callEmbedMethod(route, data) : getEmbedProperty(route, data))
}

// Setup post-robot event listener to call component methods on this route from an external domain
function setupEmbedApi (routeName) {
  embedRoutes.add(routeName)
  const listener = async (event) => executeEmbedCommand(routeName, event.data)
  // Listen to an event named according to current route name
  postRobot.on(routeName, listener)
  // This is for backward compatibility because at some point we have changed route naming
  // in order to make activities configurable (see https://github.com/kalisio/kano/issues/154)
  // eg 'map' => 'map-activity'
  if (routeName.endsWith('-activity')) postRobot.on(routeName.replace('-activity', ''), listener)
}

// Methods of the time singleton that can be remotely called
const TIME_COMMANDS = ['getCurrentTime', 'setCurrentTime', 'setNow', 'isRealtime', 'startRealtime', 'stopRealtime']

// Execute a command received from a remote client (e.g. MCP bridge) through the commands service
export async function executeRemoteCommand (command) {
  const { activity, property } = command
  const method = command.command
  // Remote commands can only target public methods or properties directly owned by the component,
  // not nested objects like the API or internal Vue properties
  const target = method || property
  if (target && (target.includes('.') || target.startsWith('$') || target.startsWith('_'))) {
    throw new Error(`Cannot access ${target} remotely`)
  }
  if (activity === 'time') {
    if (!TIME_COMMANDS.includes(method)) throw new Error(`Unknown time command ${method}`)
    const args = (Array.isArray(command.args) ? command.args : [command.args])
    return Time[method](...args)
  }
  const routeName = getEmbedRouteName(activity)
  if (!routeName) throw new Error(`Unknown activity ${activity}`)
  // Activate the target route first if required
  await executeEmbedCommand(routeName)
  if (method) {
    // Check the method exists on the target component to avoid silently ignoring it
    const route = _.find(_.get(Router.get().currentRoute.value, 'matched', []), { name: routeName })
    const component = getEmbedComponent(route)
    if (!component || (typeof component[method] !== 'function')) throw new Error(`Unknown ${activity} command ${method}`)
    return executeEmbedCommand(routeName, { command: method, args: command.args })
  }
  if (property) return executeEmbedCommand(routeName, { property })
}

export function serializeLayerForEmbedEvent (layer) {
  if (!layer) return
  // Take care to not serialize unecessary data and that post-robot serializes functions
  // Take care to not serialize internal Leaflet structures that might contain circular references
  return Object.assign(_.omit(layer, ['leaflet', 'getPlanetApi', 'actions']), {
    leaflet: (layer.leaflet ? _.mapValues(layer.leaflet, value => (typeof value === 'function') || (value instanceof L.Class) ? undefined : value) : undefined)
  })
}

export async function sendEmbedEvent (...args) {
  // Will fail if not integrated as iframe so check
  if (window.parent !== window) {
    // If no listener post-robot raises an error
    try {
      // For debug purpose only, avoid flooding the browser
      // logger.debug('Sending embed event with', ...args)
      const response = await postRobot.send(window.parent, ...args)
      return response
    } catch (error) {
      logger.debug('[KANO] ' + error.message)
    }
  }
}

// Build vue router config from our config file
export function buildRoutes (config) {
  function buildRoutesRecursively (config, routes, parentRoute) {
    _.forOwn(config, (value, key) => {
      // The key is always the path for the route
      const route = {
        path: key,
        name: key,
        // "Inherit" meta data on nested routes
        meta: (parentRoute ? Object.assign({}, parentRoute.meta) : {})
      }
      // If value is a simple string this is a shortcut:
      // - name = path
      // - component = value
      // Otherwise we have an object similar to what expect vue-router,
      // we simply return the async component loading function with the given component value
      if (typeof value === 'string') {
        route.component = () => import(`@components/${value}.vue`)
      } else {
        // Take care that path can be empty so we cannot just check with a if
        if (_.has(value, 'path')) {
          route.path = value.path
        }
        // Take care that name can be empty so we cannot just check with a if
        if (_.has(value, 'name')) {
          route.name = value.name
        }
        if (_.has(value, 'component')) {
          route.component = () => import(`@components/${value.component}.vue`)
          if (_.has(value, 'embedApi')) {
            setupEmbedApi(route.name)
          }
        }
        if (_.has(value, 'props')) {
          route.props = value.props
        }
        if (_.has(value, 'meta')) {
          // Override parent meta if child meta given
          Object.assign(route.meta, value.meta)
        }
        if (_.has(value, 'redirect')) {
          _.set(route, 'redirect', value.redirect)
        }
      }

      // Check for any children to recurse
      if (value.children) {
        route.children = []
        buildRoutesRecursively(value.children, route.children, route)
      }
      routes.push(route)
    })
  }

  const routes = []
  buildRoutesRecursively(config, routes)
  return routes
}
