// Inventaire déterministe des routes NestJS livrées. Aucun serveur ni secret requis.
import ts from 'typescript';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
const roots = { auth: resolve(process.env.AUTH_SOURCE ?? '../pokeledger-auth'), core: resolve(process.env.CORE_SOURCE ?? '../pokeledger-core-api') };
async function files(dir) { const entries = await readdir(dir, { withFileTypes: true }); return (await Promise.all(entries.filter(e => e.name !== 'generated').map(e => e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]))).flat(); }
function decorators(node) {
  return (ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : []).filter(d => ts.isCallExpression(d.expression)).map(d => ({ name: d.expression.expression.getText(), args: d.expression.arguments }));
}
function literal(node) { if (!node) return ''; if (ts.isStringLiteral(node)) return node.text; throw new Error(`Non-literal route needs manual support: ${node.getText()}`); }
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const string = { type: 'string' };
const bodies = {
  '/auth/login': object({ identifier: string, password: { type: 'string', format: 'password' } }),
  '/auth/register': object({ email: { type: 'string', format: 'email' }, username: string, password: { type: 'string', format: 'password' } }),
  '/auth/forgot-password': object({ email: { type: 'string', format: 'email' } }),
  '/auth/reset-password': object({ email: { type: 'string', format: 'email' }, code: string, password: { type: 'string', format: 'password' } }),
  '/admin/catalog/sync': object({ mode: { type: 'string', enum: ['full', 'incremental'] } }),
  // Auth v0.3.1, RM-ACC-11 : seul le mot de passe actuel est envoyé.
  '/auth/account': object({ password: { type: 'string', format: 'password' } }),
};
for (const [service, root] of Object.entries(roots)) {
  const paths = {};
  for (const filename of (await files(join(root, 'src'))).filter(f => f.endsWith('.controller.ts')).sort()) {
    const source = ts.createSourceFile(filename, await readFile(filename, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const node of source.statements.filter(ts.isClassDeclaration)) {
      const controller = decorators(node).find(d => d.name === 'Controller');
      if (!controller) continue;
      const prefixes = controller.args[0] && ts.isArrayLiteralExpression(controller.args[0]) ? controller.args[0].elements.map(literal) : [literal(controller.args[0])];
      const classGuarded = decorators(node).some(d => d.name === 'UseGuards');
      for (const method of node.members.filter(ts.isMethodDeclaration)) {
        const metadata = decorators(method);
        const route = metadata.find(d => ['Get', 'Post', 'Put', 'Patch', 'Delete', 'Head', 'Options'].includes(d.name));
        if (!route) continue;
        for (const prefix of prefixes) {
        const path = ('/' + [prefix, literal(route.args[0])].filter(Boolean).join('/')).replace(/:([A-Za-z0-9_]+)/g, '{$1}');
        const verb = route.name.toLowerCase();
        const guarded = classGuarded || metadata.some(d => d.name === 'UseGuards');
        const sourceRef = `${relative(root, filename)}:${source.getLineAndCharacterOfPosition(method.getStart()).line + 1}`;
        const parameters = [...path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: string }));
        let body = false;
        for (const parameter of method.parameters) {
          for (const d of decorators(parameter)) {
            if (d.name === 'Body') body = true;
            if (['Query', 'Headers'].includes(d.name) && d.args[0] && ts.isStringLiteral(d.args[0]) && d.args[0].text.toLowerCase() !== 'authorization') parameters.push({ name: d.args[0].text, in: d.name === 'Query' ? 'query' : 'header', required: false, schema: string });
          }
        }
        const operation = {
          operationId: `${node.name.text}_${method.name.getText()}`,
          tags: [prefix.split('/')[0] || 'Service'],
          summary: `${route.name.toUpperCase()} ${path}`,
          description: `Route extraite de ${sourceRef}. ${path.startsWith('/admin/') ? 'Rôle admin obligatoire, vérifié en base par Core. ' : ''}Les schémas non annotés restent volontairement ouverts : consulter le contrôleur et les contrats du service pour leurs validations détaillées.`,
          'x-source': sourceRef,
          security: guarded || (service === 'auth' && ['/auth/logout', '/auth/refresh', '/auth/account'].includes(path)) ? [{ session: [] }] : [],
          parameters,
          responses: { default: { description: 'Réponse du service. Voir le contrat et le contrôleur référencés pour les codes et le corps détaillés.' } },
        };
        const code = metadata.find(d => d.name === 'HttpCode')?.args[0];
        if (code && ts.isNumericLiteral(code)) operation.responses[code.text] = { description: 'Réponse de succès déclarée par le contrôleur' };
        if (guarded) { operation.responses['401'] = { description: 'Session absente, supprimée ou expirée' }; operation.responses['403'] = { description: 'Rôle insuffisant' }; }
        if (body) operation.requestBody = { required: true, content: { 'application/json': { schema: bodies[path] ?? { type: 'object', additionalProperties: true, description: 'Schéma détaillé non annoté dans le service. Voir x-source.' } } } };
        if (paths[path]?.[verb]) throw new Error(`Duplicate route: ${verb} ${path}`);
        (paths[path] ??= {})[verb] = operation;
        }
      }
    }
  }
  const revision = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' }).trim() !== '';
  const spec = { openapi: '3.0.3', info: { title: `PokeLedger ${service === 'auth' ? 'Auth' : 'Core'}`, version: '0.1.0', description: `Inventaire des routes livrées, extrait des contrôleurs NestJS. Révision ${revision}${dirty ? ' + modifications locales' : ''}. Les schémas ouverts signalent les contrats à enrichir ; aucun schéma métier n’est inventé. Le portail ne permet pas d’exécuter les routes depuis Swagger.` }, 'x-source-revision': revision, 'x-source-dirty': dirty, paths, components: { securitySchemes: { session: { type: 'http', scheme: 'bearer', description: 'Token opaque de session en base, pas un JWT.' } } } };
  await writeFile(`openapi/${service}.json`, JSON.stringify(spec, null, 2) + '\n');
  console.log(`${service}: ${Object.values(paths).reduce((n, methods) => n + Object.keys(methods).length, 0)} routes`);
}
