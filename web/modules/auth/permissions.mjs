const roles = new Map([
  ['reception', ['patients:read', 'patients:write', 'agenda:read', 'agenda:write', 'recalls:read', 'recalls:write']],
  ['clinico', ['patients:read', 'agenda:read', 'clinical:read', 'clinical:write', 'treatment:read', 'treatment:write', 'documents:read', 'documents:write']],
  ['contabilita', ['patients:read', 'account:read', 'account:write', 'insurance:read', 'insurance:write', 'reports:read']],
  ['amministratore', ['audit:read']],
  ['esportazione', ['patients:read', 'exchange:read']],
]);

export function permissionsFor(userRoles) {
  return [...new Set(userRoles.flatMap(role => roles.get(role) ?? []))];
}

const id = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const patient = '^/api/patients/' + id;
const resourceRules = [
  [new RegExp('^/api/patients(?:/' + id + ')?$'), 'patients'],
  [new RegExp('^/api/agenda(?:/' + id + ')?$'), 'agenda'],
  [new RegExp(patient + '/clinical(?:/(?:notes|teeth|procedures))?$'), 'clinical'],
  [new RegExp(patient + '/treatment$'), 'treatment'],
  [new RegExp(patient + '/account$'), 'account'],
  [new RegExp(patient + '/documents(?:/' + id + ')?$'), 'documents'],
  [new RegExp('^/api/recalls$|' + patient + '/(?:recalls(?:/' + id + ')?|communications)$'), 'recalls'],
  [new RegExp(patient + '/insurance(?:/estimate)?$'), 'insurance'],
  [/^\/api\/reports(?:\.csv)?$/, 'reports'],
  [new RegExp(patient + '/exchange[.]json$'), 'exchange'],
  [/^\/api\/audit$/, 'audit'],
];
const firstId = new RegExp('/(' + id + ')(?:/|$)');

export function apiRule(path, method) {
  const match = resourceRules.find(([pattern]) => pattern.test(path));
  if (!match) return null;
  const resource = match[1];
  const action = method === 'GET' || path.endsWith('/insurance/estimate') ? 'read' : 'write';
  return { permission: resource + ':' + action, targetId: firstId.exec(path)?.[1] ?? null };
}
