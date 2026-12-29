import { REVIEW_SOURCE_LIMIT } from '@aieditor/shared';
import { syntaxTree } from '@codemirror/language';
import type { EditorState, Text } from '@codemirror/state';
import { methods } from './methodSymbols.ts';

type Tree = ReturnType<typeof syntaxTree>;
type Node = Tree['topNode'];
type Binding = { id: Node; declaration: Node; scope: Node; owner?: Node };
type Index = Map<string, Binding[]>;

export interface ImportTarget {
  source: string;
  name: string;
  member?: string;
  receiver?: 'instance' | 'static';
  arity?: number;
  typeOnly?: boolean;
}
export interface Definition {
  kind?: 'value' | 'type';
  from: number;
  to: number;
  signature: string;
  description: string;
  line: number;
  imported?: ImportTarget;
  external?: boolean;
}

const indexes = new WeakMap<Tree, Index | null>();
export const SYMBOL_LIMIT = REVIEW_SOURCE_LIMIT;
const identifiers = new Set([
  'VariableName',
  'VariableDefinition',
  'PropertyName',
  'PropertyDefinition',
  'TypeName',
  'TypeDefinition',
  'JSXIdentifier',
]);
// Python control-flow suites do not introduce lexical scopes. JS var skips blocks and loops too.
const functionScopes = new Set([
  'Script',
  'StaticBlock',
  'Property', // object literal method
  'ClassDefinition',
  'ArrowFunction',
  'FunctionExpression',
  'FunctionDeclaration',
  'FunctionDefinition',
  'MethodDeclaration',
]);
const lexicalScopes = new Set([...functionScopes, 'Block', 'CatchClause', 'ForStatement']);
const bindingPatterns = new Set(['ArrayPattern', 'ObjectPattern', 'PatternProperty']);
const owners = new Set([
  'ClassDeclaration',
  'ClassDefinition',
  'ClassExpression',
  'ObjectExpression',
  'InterfaceDeclaration',
]);
function nearest(node: Node | null, names: Set<string>) {
  while (node && !names.has(node.name)) node = node.parent;
  return node;
}
const text = (doc: Text, node: Node | null | undefined) => (node ? doc.sliceString(node.from, node.to) : '');

function binding(id: Node): Binding | undefined {
  let declaration = id.parent;
  if (id.name === 'VariableDefinition') {
    while (declaration && bindingPatterns.has(declaration.name)) declaration = declaration.parent;
  }
  if (!declaration) return;
  let owner: Node | undefined;
  switch (declaration.name) {
    case 'FunctionDefinition':
    case 'ClassDefinition':
      if (id.name !== 'VariableName') return;
      owner = declaration.parent?.parent?.name === 'ClassDefinition' ? declaration.parent.parent : undefined;
      break;
    case 'Property':
    case 'PropertyDeclaration':
    case 'MethodDeclaration':
    case 'MethodType':
      if (id.name !== 'PropertyDefinition') return;
      owner = nearest(declaration.parent, owners) ?? undefined;
      if (!owner) return;
      break;
    case 'ImportStatement': {
      const keyword = declaration.getChild('import');
      if (!keyword || !declaration.getChild('from') || id.from < keyword.to || id.nextSibling?.name === 'as')
        return;
      break;
    }
    case 'ImportGroup':
      if (id.name !== 'VariableDefinition' || !declaration.parent) return;
      declaration = declaration.parent;
      break;
    case 'ParamList':
      if (
        id.name !== 'VariableDefinition' &&
        !(id.name === 'VariableName' && declaration.parent?.name === 'FunctionDefinition')
      )
        return;
      break;
    case 'AssignStatement':
      if (declaration.firstChild?.from !== id.from) return;
      break;
    case 'CatchClause':
      if (id.name !== 'VariableDefinition') return;
      return { id, declaration, scope: declaration };
    case 'ClassDeclaration':
    case 'FunctionDeclaration':
    case 'InterfaceDeclaration':
    case 'TypeAliasDeclaration':
    case 'ForOfSpec':
    case 'ForInSpec':
    case 'VariableDeclaration':
    case 'ImportDeclaration':
      if (id.name !== 'VariableDefinition' && id.name !== 'TypeDefinition') return;
      break;
    default:
      return;
  }
  const functionScoped =
    declaration.name === 'AssignStatement' ||
    declaration.name === 'FunctionDefinition' ||
    declaration.name === 'ClassDefinition' ||
    declaration.firstChild?.name === 'var' ||
    ((declaration.name === 'ForOfSpec' || declaration.name === 'ForInSpec') && !!declaration.getChild('var'));
  const scope = nearest((owner ?? declaration).parent, functionScoped ? functionScopes : lexicalScopes);
  if (scope) return { id, declaration, scope, owner };
}

/** One bounded walk on first use of a parsed revision. No work on keystrokes or filesystem events. */
function index(tree: Tree, doc: Text) {
  if (doc.length > SYMBOL_LIMIT || tree.length !== doc.length || tree.topNode.name !== 'Script') return null;
  const cached = indexes.get(tree);
  if (cached !== undefined) return cached;
  const table: Index = new Map();
  const cursor = tree.cursor();
  let count = 0;
  do {
    if (++count > 40_000) {
      indexes.set(tree, null);
      return null;
    }
    if (!identifiers.has(cursor.name) || cursor.to - cursor.from > 160) continue;
    const entry = binding(cursor.node);
    if (!entry) continue;
    const key = text(doc, entry.id);
    const group = table.get(key);
    if (group) group.push(entry);
    else table.set(key, [entry]);
  } while (cursor.next());
  indexes.set(tree, table);
  return table;
}

function local(table: Index, name: string, pos: number) {
  let found: Binding | undefined;
  for (const entry of table.get(name) ?? []) {
    const { scope, owner, id } = entry;
    if (owner || scope.from > pos || scope.to <= pos) continue;
    if (!found || scope.from > found.scope.from || (scope.from === found.scope.from && id.from <= pos))
      found = entry;
  }
  return found;
}

function ownedMember(table: Index, owner: Node, name: string, receiver?: ImportTarget['receiver']) {
  const isClass = owner.name === 'ClassDeclaration' || owner.name === 'ClassExpression';
  return table.get(name)?.find((entry) => {
    if (entry.owner?.from !== owner.from || entry.owner.to !== owner.to) return false;
    return !isClass || !receiver || !!entry.declaration.getChild('static') === (receiver === 'static');
  });
}

function importTarget(doc: Text, { declaration, id }: Binding): ImportTarget | undefined {
  if (declaration.name === 'ImportStatement') {
    // Resolve direct Python imports within the repository, without executing
    // package code or consulting the machine's installed packages.
    const module = /^from\s+(\.{0,16})(\w+(?:\.\w+)*)\s+import\b/.exec(
      doc.sliceString(declaration.from, Math.min(declaration.to, declaration.from + 512)),
    );
    if (!module) return;
    const parents = Math.max(0, module[1]!.length - 1);
    const original = id.prevSibling?.name === 'as' ? id.prevSibling.prevSibling : id;
    return {
      source: (parents ? '../'.repeat(parents) : './') + module[2]!.replaceAll('.', '/'),
      name: text(doc, original),
    };
  }
  if (declaration.name !== 'ImportDeclaration') return;
  const source = text(doc, declaration.getChild('String')).slice(1, -1);
  if (!/^\.{1,2}\//.test(source)) return;
  const original = id.prevSibling?.name === 'as' ? id.prevSibling.prevSibling : id;
  const name =
    id.parent?.name === 'ImportGroup' ? text(doc, original) : original?.name === 'Star' ? '*' : 'default';
  return { source, name };
}

function unwrap(node: Node | null | undefined) {
  while (
    node?.name === 'ParenthesizedExpression' ||
    node?.name === 'ParameterizedType' ||
    node?.name === 'InstantiationExpression'
  ) {
    node = node.name === 'ParenthesizedExpression' ? node.firstChild?.nextSibling : node.firstChild;
  }
  return node;
}

function constructorOf(node: Node | null | undefined) {
  if (node?.name === 'NewExpression') return node.getChild('new')?.nextSibling;
}

function bindingValue({ id, declaration }: Binding) {
  if (id.parent?.name !== declaration.name) return {};
  // Inspect this declarator or parameter only, even when the declaration contains several.
  let next = id.nextSibling;
  if (next?.name === 'Optional' || next?.name === 'DefiniteAssignment') next = next.nextSibling;
  let type: Node | null | undefined;
  if (next?.name === 'TypeAnnotation' || next?.name === 'TypeDef') {
    type = next.firstChild?.nextSibling;
    if (type?.name === 'TypeofType') type = type.firstChild?.nextSibling;
    next = next.nextSibling;
  }
  const value = next?.name === 'Equals' || next?.name === 'AssignOp' ? unwrap(next.nextSibling) : undefined;
  return { type, value };
}

function referenceBinding(table: Index, doc: Text, reference: Node | null | undefined) {
  const node = unwrap(reference);
  if (!node || node.from === node.to || node.to - node.from > 160) return;
  if (node.name === 'VariableName' || node.name === 'TypeName' || node.name === 'VariableDefinition') {
    const entry = local(table, text(doc, node), node.from);
    if (entry) return { entry };
  }
  if (node.name === 'MemberExpression' || node.name === 'IndexedType') {
    const namespace = node.firstChild;
    const separator = namespace?.nextSibling;
    const property = separator?.nextSibling;
    if (
      (namespace?.name === 'VariableName' || namespace?.name === 'TypeName') &&
      separator?.name === '.' &&
      (property?.name === 'PropertyName' || property?.name === 'TypeName')
    ) {
      const entry = local(table, text(doc, namespace), namespace.from);
      if (entry && importTarget(doc, entry)?.name === '*') return { entry, exported: text(doc, property) };
    }
  }
}

function member(table: Index, doc: Text, node: Node, name: string): Definition | undefined {
  const expression = node.parent;
  if (expression?.name !== 'MemberExpression') return;
  const receiver = unwrap(expression.firstChild);
  if (!receiver || receiver.to > node.from || receiver.to - receiver.from > 160) return;
  if (receiver.name === 'this' || ['self', 'cls'].includes(text(doc, receiver))) {
    const owner = nearest(expression, owners);
    if (owner && (receiver.name === 'this' || owner.name === 'ClassDefinition')) {
      const entry = ownedMember(table, owner, name);
      return entry && describe(doc, entry);
    }
  }
  const constructed = constructorOf(receiver);
  let kind: ImportTarget['receiver'] = constructed ? 'instance' : 'static';
  let target = referenceBinding(table, doc, constructed ?? receiver);
  if (!target) return;
  const { entry } = target;
  if (
    entry.declaration.name !== 'ImportDeclaration' &&
    entry.declaration.name !== 'ImportStatement' &&
    !owners.has(entry.declaration.name)
  ) {
    const { type, value } = bindingValue(entry);
    const constructedClass =
      entry.declaration.name === 'AssignStatement' && value?.name === 'CallExpression'
        ? value.firstChild
        : constructorOf(value);
    if (!type && !constructedClass) {
      const match = value && ownedMember(table, value, name);
      return match ? describe(doc, match) : undefined;
    }
    kind = type?.parent?.name === 'TypeofType' ? 'static' : 'instance';
    target = referenceBinding(table, doc, type ?? constructedClass);
    if (!target) return;
  }
  const imported = importTarget(doc, target.entry);
  if (imported) {
    const { source } = imported;
    const destination =
      imported.name === '*' && !target.exported
        ? { source, name }
        : { source, name: target.exported ?? imported.name, member: name, receiver: kind };
    return { ...describe(doc, target.entry), imported: destination };
  }
  const match = ownedMember(table, target.entry.declaration, name, kind);
  return match && describe(doc, match);
}

function documentation(doc: Text, decl: Node) {
  const statement = decl.getChild('Body')?.firstChild?.nextSibling;
  const first = statement?.name === 'ExpressionStatement' ? statement.firstChild : null;
  if (first?.name === 'String') {
    return doc
      .sliceString(first.from, Math.min(first.to, first.from + 600))
      .replace(/^(?:"""|'''|"|')|(?:"""|'''|"|')$/g, '')
      .trim();
  }
  const prev = decl.prevSibling;
  if (
    !prev ||
    !['BlockComment', 'LineComment', 'Comment'].includes(prev.name) ||
    decl.from - prev.from > 1200 ||
    doc.lineAt(decl.from).number - doc.lineAt(prev.to).number > 1
  )
    return '';
  return text(doc, prev)
    .replace(/^\/\*+|\*\/$/g, '')
    .replace(/^\s*(?:\*|\/\/|#)\s?/gm, '')
    .trim()
    .slice(0, 600);
}

function describe(doc: Text, entry: Binding): Definition {
  const { id, declaration } = entry;
  const decl = declaration.parent?.name === 'ExportDeclaration' ? declaration.parent : declaration;
  const fn =
    declaration.getChild('ArrowFunction') ?? declaration.getChild('FunctionExpression') ?? declaration;
  const parameter = declaration.name === 'ParamList';
  const after = id.nextSibling;
  const end = parameter
    ? after?.name === 'TypeAnnotation' || after?.name === 'TypeDef'
      ? after.to
      : id.to
    : (fn.getChild('Block')?.from ??
      fn.getChild('Body')?.from ??
      fn.getChild('ClassBody')?.from ??
      fn.getChild('ObjectType')?.from ??
      fn.getChild('ObjectExpression')?.from ??
      fn.getChild('Arrow')?.to ??
      decl.to);
  const start = parameter ? id.from : decl.from;
  const signature = doc
    .sliceString(start, Math.min(end, start + 240))
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/;$/, '');
  const definition: Definition = {
    from: id.from,
    to: id.to,
    line: doc.lineAt(id.from).number,
    signature,
    description: documentation(doc, decl),
  };
  const imported = importTarget(doc, entry);
  if (imported && imported.name !== '*') definition.imported = imported;
  else if (!imported && declaration.name === 'ImportDeclaration') definition.external = true;
  return definition;
}

export function definitionAt(state: EditorState, pos: number, side: -1 | 0 | 1 = 0) {
  const tree = syntaxTree(state);
  let node = tree.resolveInner(pos, side);
  if (tree.topNode.name === 'Document') {
    const symbol = (name: string) =>
      name === 'method' || name.startsWith('variableName') || name === 'typeName';
    if (!side && !symbol(node.name)) {
      node = tree.resolveInner(pos, -1);
      if (!symbol(node.name)) node = tree.resolveInner(pos, 1);
    }
    if (!symbol(node.name)) return;
    const definition = methods(state)?.matches.get(node.from);
    if (definition) return { from: node.from, to: node.to, definition };
    return;
  }
  if (!side && !identifiers.has(node.name)) {
    node = tree.resolveInner(pos, -1);
    if (!identifiers.has(node.name)) node = tree.resolveInner(pos, 1);
  }
  if (!identifiers.has(node.name) || node.to - node.from > 160) return;
  const doc = state.doc;
  const table = index(tree, doc);
  if (!table) return;
  const name = text(doc, node);
  const entry = table.get(name)?.find((b) => b.id.from === node.from);
  const localEntry = entry ?? (node.name === 'PropertyName' ? undefined : local(table, name, node.from));
  const definition = localEntry
    ? describe(doc, localEntry)
    : node.name === 'PropertyName'
      ? member(table, doc, node, name)
      : undefined;
  if (definition) return { from: node.from, to: node.to, definition };
}

/** Resolve an export list locally. A from clause or an imported binding would require another hop. */
function listedExport(tree: Tree, doc: Text, name: string) {
  for (const statement of tree.topNode.getChildren('ExportDeclaration')) {
    if (statement.getChild('from')) continue;
    const group = statement.getChild('ExportGroup');
    if (!group) continue;
    for (const id of group.getChildren('VariableName')) {
      if (id.prevSibling?.name === 'as') continue;
      const exposed = id.nextSibling?.name === 'as' ? id.nextSibling.nextSibling : id;
      if (text(doc, exposed) === name) return text(doc, id);
    }
  }
}

export function namedExport(
  tree: Tree,
  doc: Text,
  name: string,
  member?: string,
  receiver?: ImportTarget['receiver'],
) {
  const table = index(tree, doc);
  if (!table) return;
  const localName = listedExport(tree, doc, name);
  const defaultToken =
    name === 'default' && localName === undefined
      ? tree.topNode
          .getChildren('ExportDeclaration')
          .find((s) => s.getChild('default'))
          ?.getChild('default')
      : undefined;
  const defaultValue = unwrap(defaultToken?.nextSibling);
  const entry = defaultValue
    ? (referenceBinding(table, doc, defaultValue)?.entry ??
      referenceBinding(table, doc, defaultValue.getChild('VariableDefinition'))?.entry)
    : table.get(localName ?? name)?.find(({ declaration, owner, scope }) => {
        if (owner || scope.name !== 'Script' || declaration.name === 'ImportDeclaration') return false;
        if (['ClassDefinition', 'FunctionDefinition', 'AssignStatement'].includes(declaration.name))
          return true;
        const parent = declaration.parent;
        return (
          localName !== undefined || (parent?.name === 'ExportDeclaration' && !parent.getChild('default'))
        );
      });
  if (entry?.declaration.name === 'ImportDeclaration') return;
  if (member === undefined) {
    if (entry) return describe(doc, entry);
    // Anonymous declarations have no name to select. Anchor the jump at the default keyword.
    if (
      defaultToken &&
      defaultValue &&
      [
        'ArrowFunction',
        'FunctionDeclaration',
        'FunctionExpression',
        'ClassDeclaration',
        'ClassExpression',
        'ObjectExpression',
      ].includes(defaultValue.name)
    ) {
      return describe(doc, { id: defaultToken, declaration: defaultValue, scope: tree.topNode });
    }
    return;
  }

  const value = entry ? (bindingValue(entry).value ?? entry.declaration) : defaultValue;
  const constructedClass = constructorOf(value);
  const owner = constructedClass ? referenceBinding(table, doc, constructedClass)?.entry.declaration : value;
  const match = owner && ownedMember(table, owner, member, constructedClass ? 'instance' : receiver);
  return match && describe(doc, match);
}
