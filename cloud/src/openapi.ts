import { Registry } from './console-kit';
import { PROTOCOL_VERSION } from './protocol';

/**
 * OpenAPI 3.1 for the console API, generated from the same registry that enforces access, so the
 * declared permission of every operation is the one the gate checks.
 */
export const buildOpenApi = (registry: Registry) => {
  const paths: Record<string, any> = {};
  for (const op of registry.ops) {
    const path = `/v1/console${op.path.replace(/:([A-Za-z_]+)/g, '{$1}')}`;
    const params = [...op.path.matchAll(/:([A-Za-z_]+)/g)].map(m => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
    const access = op.access === 'public' ? [] : op.access === 'authenticated' ? ['(any signed-in agent)'] : Array.isArray(op.access) ? op.access : [op.access];
    (paths[path] ||= {})[op.method] = {
      summary: op.summary,
      operationId: `${op.method}_${op.path.replace(/[/:]+/g, '_').replace(/^_|_$/g, '')}`,
      parameters: params.length ? params : undefined,
      security: op.access === 'public' ? [] : [{ consoleCookie: [] }, { bearer: [] }],
      'x-permission': access,
      'x-mfa-setup-allowed': op.mfaSetup || undefined,
      responses: {
        200: { description: 'OK' }, 400: { $ref: '#/components/responses/Error' }, 401: { $ref: '#/components/responses/Error' },
        403: { $ref: '#/components/responses/Error' }, 404: { $ref: '#/components/responses/Error' }, 409: { $ref: '#/components/responses/Error' },
        429: { $ref: '#/components/responses/Error' },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'InvyoX Support Console API', version: `protocol-${PROTOCOL_VERSION}`,
      description: 'Internal API for InvyoX staff. Lists take limit (default 25, max 100) and cursor and return next_cursor. PATCH requires the record version (409 on conflict). Create/convert/transition/sync accept an Idempotency-Key header. Cookie-authenticated mutations need X-CSRF-Token.',
    },
    components: {
      securitySchemes: {
        consoleCookie: { type: 'apiKey', in: 'cookie', name: 'invyox_console', description: 'Browser session (HttpOnly). Mutations also need the X-CSRF-Token header.' },
        bearer: { type: 'http', scheme: 'bearer', description: 'API session token (login with client: "api") or an integration service token.' },
      },
      schemas: {
        Error: { type: 'object', required: ['code', 'message', 'request_id'], properties: { code: { type: 'string' }, message: { type: 'string' }, error: { type: 'string' }, fields: { type: 'object', additionalProperties: { type: 'string' } }, request_id: { type: 'string' } } },
      },
      responses: { Error: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
    },
    paths,
  };
};
