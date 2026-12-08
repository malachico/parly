import { describe, expect, it } from 'vitest';
import { bindCredential, credentialProblem, describeScheme, parseCardAuth, parseCredentialInput, staticAuthHeaders, supportedOptions } from '../src/hub/agentAuth.js';

describe('agent card auth', () => {
  it('reads A2A 1.0 schemes and requirements, keeping alternatives and combinations', () => {
    const auth = parseCardAuth({
      securitySchemes: {
        token: { httpAuthSecurityScheme: { scheme: 'Bearer' } },
        key: { apiKeySecurityScheme: { location: 'header', name: 'X-API-Key' } },
        cc: { oauth2SecurityScheme: { flows: { clientCredentials: { tokenUrl: 'https://auth.example.com/token', scopes: { 'tasks:write': '' } } } } },
      },
      // token, OR (key AND cc).
      securityRequirements: [{ schemes: { token: { list: [] } } }, { schemes: { key: { list: [] }, cc: { list: ['tasks:write'] } } }],
    });
    expect(auth?.options.map((o) => o.schemes.map((s) => s.type))).toEqual([['bearer'], ['apiKey', 'oauth2']]);
    // Only single-scheme alternatives are supported; the combination is not silently reduced to one part.
    expect(supportedOptions(auth).map((s) => s.type)).toEqual(['bearer']);
  });

  it('reads the 0.3 format, and marks what the hub cannot send as unsupported', () => {
    const auth = parseCardAuth({
      securitySchemes: {
        b: { type: 'http', scheme: 'basic' },
        q: { type: 'apiKey', in: 'query', name: 'key' },
        oidc: { type: 'openIdConnect', openIdConnectUrl: 'https://x' },
      },
      security: [{ b: [] }, { q: [] }, { oidc: [] }],
    });
    expect(auth?.options.map((o) => o.schemes[0]!.type)).toEqual(['basic', 'unsupported', 'unsupported']);
    expect(describeScheme(auth!.options[1]!.schemes[0]!)).toMatch(/query.*not supported/);
    expect(supportedOptions(auth).map((s) => s.type)).toEqual(['basic']);
  });

  it('is undefined for a card that declares nothing; declared schemes without requirements are each an option', () => {
    expect(parseCardAuth({ name: 'echo' })).toBeUndefined();
    expect(parseCardAuth({ securitySchemes: { t: { httpAuthSecurityScheme: { scheme: 'bearer' } } } })?.options).toEqual([{ schemes: [{ id: 't', type: 'bearer' }] }]);
  });

  it('freezes a credential whose scheme the card no longer asks for', () => {
    const bearer = parseCardAuth({ securitySchemes: { t: { httpAuthSecurityScheme: { scheme: 'bearer' } } } });
    const key = { type: 'apiKey', header: 'X-API-Key', value: 'v', for: 'apiKey:x-api-key' } as const;
    expect(credentialProblem(key, bearer)).toMatch(/now asks for a bearer token/);
    expect(credentialProblem({ for: 'bearer' }, bearer)).toBeUndefined();
    // A card that declares nothing doesn't freeze anything; nor does an agent with no credential.
    expect(credentialProblem(key, undefined)).toBeUndefined();
    expect(credentialProblem(undefined, bearer)).toBeUndefined();
  });

  it('shape-checks credential input and rejects reserved headers, line breaks and bad types', () => {
    expect(parseCredentialInput({ type: 'bearer', token: 't' })).toEqual({ type: 'bearer', token: 't' });
    expect(parseCredentialInput({ type: 'apiKey', value: 'v' })).toEqual({ type: 'apiKey', value: 'v' });
    expect(parseCredentialInput({ type: 'oauth2', clientId: 'i', clientSecret: 's', scopes: ['a'] })).toEqual({ type: 'oauth2', clientId: 'i', clientSecret: 's', scopes: ['a'] });
    expect(() => parseCredentialInput(null)).toThrow(/must be an object/);
    expect(() => parseCredentialInput({ type: 'bearer', token: 'a\nb' })).toThrow(/line breaks/);
    expect(() => parseCredentialInput({ type: 'basic', username: 'a:b', password: 'p' })).toThrow(/without ":"/);
    expect(() => parseCredentialInput({ type: 'apiKey', header: 'Host', value: 'v' })).toThrow(/header name/);
    expect(() => parseCredentialInput({ type: 'oauth2', clientId: 'i', clientSecret: 's', scopes: [''] })).toThrow(/scope names/);
    expect(() => parseCredentialInput({ type: 'cookie' })).toThrow(/credential.type/);
  });

  it('binds a credential to the scheme the card asks for, or takes it as given when the card declares nothing', () => {
    const key = parseCardAuth({ securitySchemes: { k: { apiKeySecurityScheme: { location: 'header', name: 'X-API-Key' } } } });
    // The card's header wins over a missing one; a different header doesn't match.
    expect(bindCredential({ type: 'apiKey', value: 'v' }, key)).toEqual({ type: 'apiKey', header: 'X-API-Key', value: 'v', for: 'apiKey:x-api-key' });
    expect(() => bindCredential({ type: 'apiKey', header: 'X-Other', value: 'v' }, key)).toThrow(/doesn't match/);
    expect(() => bindCredential({ type: 'bearer', token: 't' }, key)).toThrow(/doesn't match/);
    // OAuth2 takes the token URL from the card and the scopes from the owner.
    const cc = parseCardAuth({ securitySchemes: { cc: { oauth2SecurityScheme: { flows: { clientCredentials: { tokenUrl: 'https://auth.example.com/token', scopes: { a: '', b: '' } } } } } } });
    expect(bindCredential({ type: 'oauth2', clientId: 'i', clientSecret: 's' }, cc)).toMatchObject({ tokenUrl: 'https://auth.example.com/token', scopes: [] });
    // No declared auth.
    expect(bindCredential({ type: 'bearer', token: 't' }, undefined)).toEqual({ type: 'bearer', token: 't', for: 'bearer' });
    expect(() => bindCredential({ type: 'apiKey', value: 'v' }, undefined)).toThrow(/header is required/);
    expect(() => bindCredential({ type: 'oauth2', clientId: 'i', clientSecret: 's' }, undefined)).toThrow(/token URL/);
    // Only unsupported alternatives.
    const q = parseCardAuth({ securitySchemes: { q: { type: 'apiKey', in: 'query', name: 'key' } }, security: [{ q: [] }] });
    expect(() => bindCredential({ type: 'bearer', token: 't' }, q)).toThrow(/can't send yet/);
  });

  it('turns a stored credential into request headers (OAuth2 has none: the forwarder fetches a token)', () => {
    expect(staticAuthHeaders({ type: 'bearer', token: 't', for: 'bearer' })).toEqual({ Authorization: 'Bearer t' });
    expect(staticAuthHeaders({ type: 'basic', username: 'u', password: 'p', for: 'basic' })).toEqual({ Authorization: `Basic ${Buffer.from('u:p').toString('base64')}` });
    expect(staticAuthHeaders({ type: 'apiKey', header: 'X-API-Key', value: 'v', for: 'apiKey:x-api-key' })).toEqual({ 'X-API-Key': 'v' });
    expect(staticAuthHeaders({ type: 'oauth2', clientId: 'i', clientSecret: 's', tokenUrl: 'u', scopes: [], for: 'oauth2:u' })).toEqual({});
  });
});
