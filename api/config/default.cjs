const path = require('node:path')
const fs = require('node:fs')
var winston = require('winston')
const express = require('@feathersjs/express')
const isDocker = require('is-docker')

const serverPort = process.env.PORT || 8081
// Required to know webpack port so that in dev we can build correct URLs
const clientPort = process.env.CLIENT_PORT || 8080
const API_PREFIX = '/api'
// Start blocking after N requests or N auth requests
const nbRequestsPerMinute = 120
const nbAuthenticationRequestsPerMinute = 10
// Global API limiter
let apiLimiter = {
  http: {
    windowMs: 60 * 1000, // 1 minute window
    delayAfter: nbRequestsPerMinute / 2, // begin slowing down responses after the 1/2 requests
    delayMs: 1000, // slow down subsequent responses by 1 seconds per request
    max: nbRequestsPerMinute // start blocking after N requests
  },
  websocket: {
    tokensPerInterval: nbRequestsPerMinute, // start blocking after N requests
    interval: 60 * 1000 // 1 minute window
    /*
    maxConcurrency: 500, // Number of simultaneous connections globally allowed, 0 means no limit
    concurrency: 10 // Number of simultaneous connections allowed per IP, 0 means no limit
    */
  }
}
// Authentication limiter
let limiter = {
  http: {
    windowMs: 60 * 1000, // 1 minute window
    delayAfter: nbAuthenticationRequestsPerMinute / 2, // begin slowing down responses after the 1/2 requests
    delayMs: 3000, // slow down subsequent responses by 3 seconds per request
    max: nbAuthenticationRequestsPerMinute // start blocking after N requests
  },
  websocket: {
    tokensPerInterval: nbAuthenticationRequestsPerMinute, // start blocking after N requests
    interval: 60 * 1000 // 1 minute window
  }
}
let domain
// If we build a specific staging instance
if (process.env.NODE_APP_INSTANCE === 'dev') {
  domain = 'https://kano.dev.kalisio.xyz'
} else if (process.env.NODE_APP_INSTANCE === 'test') {
  domain = 'https://kano.test.kalisio.xyz'
} else if (process.env.NODE_APP_INSTANCE === 'prod') {
  domain = 'https://kano.planet.kalisio.com'
} else {
  // Otherwise we are on a developer machine
  if (process.env.NODE_ENV === 'development') {
    domain = 'http://localhost:' + clientPort // Kano app client/server port = 8080/8081
  } else {
    domain = 'http://localhost:' + serverPort // Kano app client/server port = 8081
  }
}
// Override defaults if env provided
if (process.env.SUBDOMAIN) {
  domain = 'https://kano.' + process.env.SUBDOMAIN
}
// On a developer machine will do domain = gateway = localhost
const gateway = (process.env.API_GATEWAY_URL ? process.env.API_GATEWAY_URL : domain.replace('kano', 'api'))
// Keycloak base url
const keycloakBaseUrl = `${process.env.KEYCLOAK_URL}/realms/${process.env.KEYCLOAK_REALM}/protocol/openid-connect`

// Just used for testing purpose now
apiLimiter = null
limiter = null

module.exports = {
  // Proxy your API if using any.
  // Also see /build/script.dev.js and search for "proxy api requests"
  // https://github.com/chimurai/http-proxy-middleware
  /*
  // Proxy weacast if required, see https://github.com/kalisio/kMap/issues/16
  proxyTable: {
    '/weacast/api': {
      target: weacastApi,
      changeOrigin: true,
      pathRewrite: {
        '^/weacast/api': '/api'
      }
    },
    '/weacast/apiws': {
      target: weacastApi,
      changeOrigin: true,
      ws: true,
      pathRewrite: {
        '^/weacast/apiws': '/apiws'
      }
    }
  },
  */
  domain,
  gateway,
  host: process.env.HOSTNAME || 'localhost',
  port: serverPort,
  distPath: fs.existsSync(path.join(__dirname, '../../dist/pwa')) ? path.join(__dirname, '../../dist/pwa') : path.join(__dirname, '../../dist/spa'),
  /* To enable HTTPS
  https: {
    key: path.join(__dirname, 'server.key'),
    cert: path.join(__dirname, 'server.crt'),
    port: process.env.HTTPS_PORT || 8084
  },
  */
  apiPath: API_PREFIX,
  pluginPath: path.join(__dirname, '..', 'src', 'plugin.js'),
  socketio: {
    // This avoid the issue of disconnecting the socket when sending a large amout of data
    // See https://github.com/socketio/socket.io/issues/2666, https://github.com/socketio/socket.io/issues/2769
    pingTimeout: 30000,
    // Used to avoid DoS by limiting max message size
    maxHttpBufferSize: 10 * 1024 * 1024 // 10MB
  },
  bodyParser: {
    json: { limit: 10 * 1024 * 1024 } // 10MB
  },
  helmet: {
    /* X-Frame-Options is limited to a single domain,
    // which is not easy to use in dev mode, best to rely on Content-Security-Policy
    frameguard: {
      action: 'allow-from',
      domain: 'http://localhost'
    }
    */
    contentSecurityPolicy: {
      // Since helmet v4 default directives (eg script-src 'self') are added unless disabled,
      // they would block WebAssembly (automerge), map tiles or API calls on other domains.
      // A default-src is required since helmet v5, keep it permissive to only restrict frame ancestors.
      useDefaults: false,
      directives: {
        defaultSrc: ['*', 'data:', 'blob:'],
        scriptSrc: ['*', 'data:', 'blob:', "'unsafe-inline'", "'unsafe-eval'"],
        styleSrc: ['*', 'data:', 'blob:', "'unsafe-inline'"],
        frameAncestors: [
          'http://localhost:*',
          'https://*.kalisio.xyz',
          'https://*.kalisio.com',
          'https://*.kalisio.fr'
        ]
      }
    },
    frameguard: false
  },
  commands: {
    // Delay to wait for a client to answer a command sent through the commands service (e.g. by the MCP hub)
    timeout: process.env.COMMANDS_TIMEOUT ? parseInt(process.env.COMMANDS_TIMEOUT) : 30000
  },
  distribution: { // Distribute data services only
    services: (service) => !service.path.includes('users') &&
                           !service.path.includes('authentication') &&
                           !service.path.includes(':provider') &&
                           !service.path.includes('authorisations') &&
                           !service.path.includes('features') &&
                           !service.path.includes('projects') &&
                           !service.path.includes('geocoder') &&
                           // Browser windows of users registered on this server to execute commands
                           !service.path.includes('command-clients'),
    remoteServices: (service) => (service.key === 'weacast') || (service.key === 'crisis') || (service.key === 'katalog'),
    // Distribute at least modelName and pagination for KFS to know about features services
    remoteServiceOptions: () => ['modelName', 'paginate'],
    middlewares: { after: express.errorHandler() },
    // When called internally from remote service do not authenticate,
    // this assumes a gateway scenario where authentication is performed externally
    authentication: false,
    key: 'kano',
    healthcheckPath: API_PREFIX + '/distribution/',
    // Increase default timeout due to possible large data volume
    timeout: process.env.DISTRIBUTION_TIMEOUT ? parseInt(process.env.DISTRIBUTION_TIMEOUT) : 60000
  },
  automerge: {
    syncServerUrl: process.env.AUTOMERGE_SYNC_SERVER_URL,
    syncServerWsPath: process.env.AUTOMERGE_SYNC_SERVER_PATH || 'offline',
    directory: process.env.AUTOMERGE_DIRECTORY || path.join(__dirname, '../automerge'),
    serverId: process.env.AUTOMERGE_SERVER_ID || 'kano',
    syncServicePath: API_PREFIX + '/offline'
  },
  paginate: {
    default: 10,
    max: 50
  },
  // Global API limiter
  apiLimiter,
  // Reject stateless tokens (ie not bound to a user) that do not target a project with the project claim,
  // enabled by default unless explicitly disabled
  allowStatelessProjectTokensOnly: process.env.ALLOW_STATELESS_PROJECT_TOKENS_ONLY !== 'false',
  authentication: {
    secret: process.env.APP_SECRET,
    appId: process.env.APP_ID,
    path: API_PREFIX + '/authentication',
    service: API_PREFIX + '/users',
    entity: 'user',
    authStrategies: [
      'jwt',
      'local'
    ],
    local: {
      usernameField: 'email',
      passwordField: 'password'
    },
    jwtOptions: {
      header: {
        typ: 'JWT' // See https://tools.ietf.org/html/rfc7519#section-5.1
      },
      audience: process.env.SUBDOMAIN || 'kalisio', // The resource server where the token is processed
      issuer: 'kalisio', // The issuing server, application or resource
      algorithm: 'HS256', // See https://github.com/auth0/node-jsonwebtoken#jwtsignpayload-secretorprivatekey-options-callback
      expiresIn: '1d'
    },
    oauth: {
      redirect: domain,
      defaults: {
        origin: domain
      },
      keycloak: (process.env.KEYCLOAK_CLIENT_ID ? {
        key: process.env.KEYCLOAK_CLIENT_ID,
        secret: process.env.KEYCLOAK_CLIENT_SECRET,
        oauth: 2,
        scope: ['openid'],
        authorize_url: `${keycloakBaseUrl}/auth`,
        access_url: `${keycloakBaseUrl}/token`,
        profile_url: `${keycloakBaseUrl}/userinfo`,
        logout_url: `${keycloakBaseUrl}/logout`,
        nonce: true
      } : undefined)
    },
    passwordPolicy: {
      minLength: 8,
      maxLength: 128,
      uppercase: true,
      lowercase: true,
      digits: true,
      symbols: true,
      prohibited: fs.readFileSync(path.join(__dirname, '10k_most_common_passwords.txt')).toString().split('\n'),
      history: 5
    },
    // Authentication limiter
    limiter,
    defaultUsers: [
      {
        email: 'admin-kano@kalisio.xyz',
        password: 'Pass;word1',
        name: 'Admin',
        catalog: { permissions: 'owner' },
        layers: [{
          name: 'Layers.LAB',
          permissions: 'manager',
          probeService: 'lab-stations',
          service: 'lab-observations'
        }, {
          name: 'Layers.LAB_MEASUREMENTS',
          permissions: 'manager',
          service: 'lab-measurements'
        }]
      },
      {
        email: 'user-kano@kalisio.xyz',
        password: 'Pass;word1',
        name: 'User'
      }
    ],
    disallowRegistration: true
  },
  authorisation: {
    cache: {
      maxUsers: 1000
    }
  },
  configurations: {
    // Nothing specific here
  },
  defaultConfigurations: [{
    name: 'userCategoriesOrder',
    value: []
  }, {
    name: 'defaultCategoriesOrder',
    value: [
      "Categories.LAB_LAYERS",
      "Categories.ADMINISTRATIVE_LAYERS",
      "Categories.POPULATION_LAYERS",
      "Categories.ATMOSPHERIC_LAYERS",
      "Categories.BUSINESS_LAYERS",
      "Categories.HYDROGRAPHY_LAYERS",
      "Categories.INFRASTRUCTURE_LAYERS",
      "Categories.RADIOACTIVITY_LAYERS",
      "Categories.SENSOR_LAYERS",
      "Categories.SHOT_LAYERS",
      "Categories.WEATHER_MEASURE_LAYERS",
      "Categories.WEATHER_FORECAST_LAYERS",
      "Categories.TERRAIN_LAYERS",
      "Categories.BASE_LAYERS",
    ],
  }, {
    name: 'userOrphanLayersOrder',
    value: []
  }],
  projects: {
    // Nothing specific here
  },
  styles: {
    paginate: {
      default: 20,
      max: 250
    }
  },
  tags: {
    // Nothing specific here
  },
  cesium: {
    token: process.env.CESIUM_TOKEN
  },
  mapillary: {
    token: process.env.MAPILLARY_TOKEN
  },
  panoramax: {
    // empty for now
  },
  logs: {
    Console: {
      format: winston.format.combine(winston.format.colorize(), winston.format.simple()),
      level: (process.env.NODE_ENV === 'development' ? 'verbose' : 'info')
    },
    DailyRotateFile: {
      format: winston.format.json(),
      dirname: path.join(__dirname, '..', 'logs'),
      filename: 'kano-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      maxFiles: '30d'
    }
  },
  db: {
    adapter: 'mongodb',
    url: process.env.DB_URL || (isDocker() ? 'mongodb://mongodb:27017/kano' : 'mongodb://127.0.0.1:27017/kano'),
    // We allow for a separate DB to hold shared data
    secondaries: (process.env.DATA_DB_URL ? { data: process.env.DATA_DB_URL } : undefined)
  },
  storage: (process.env.S3_BUCKET ? {
    s3Client: {
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY || process.env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY
      },
      endpoint: process.env.S3_ENDPOINT,
      region: process.env.S3_REGION,
      signatureVersion: 'v4'
    },
    bucket: process.env.S3_BUCKET
  } : undefined)
}

/*
 * proxyTable example:
 *
   proxyTable: {
      // proxy all requests starting with /api
      '/api': {
        target: 'https://some.address.com/api',
        changeOrigin: true,
        pathRewrite: {
          '^/api': ''
        }
      }
    }
 */
