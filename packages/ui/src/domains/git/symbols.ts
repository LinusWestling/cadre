import { syntaxTree } from '@codemirror/language';
import type { EditorState, Text } from '@codemirror/state';

type Tree = ReturnType<typeof syntaxTree>;
type Node = Tree['topNode'];
type Binding = { id: Node; declaration: Node; scope: Node; owner?: Node };
type Index = Map<string, Binding[]>;

export interface ImportTarget {
  source: string;
  name: string;
}
export interface Definition {
  from: number;
  to: number;
  signature: string;
  description: string;
  line: number;
  imported?: ImportTarget;
}

const indexes = new WeakMap<Tree, Index | null>();
export const SYMBOL_LIMIT = 180_000;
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
const lexicalScopes = new Set([...functionScopes, 'Block', 'ForStatement']);
const owners = new Set(['ClassDeclaration', 'ClassDefinition', 'ObjectExpression', 'InterfaceDeclaration']);
function nearest(node: Node | null, names: Set<string>) {
  while (node && !names.has(node.name)) node = node.parent;
  return node;
}
const text = (doc: Text, node: Node | null | undefined) => (node ? doc.sliceString(node.from, node.to) : '');

function binding(id: Node): Binding | undefined {
  let declaration = id.parent;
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

function member(table: Index, doc: Text, node: Node, name: string) {
  const receiver = node.parent?.firstChild;
  if (!receiver || receiver.to > node.from || receiver.to - receiver.from > 160) return;
  const target = text(doc, receiver);
  const own = target === 'this' || target === 'self' || target === 'cls';
  const binding = own ? undefined : local(table, target, node.from);
  let owner = own ? nearest(node.parent, owners) : binding?.declaration;
  if (owner && binding && !owners.has(owner.name)) {
    // Look only at this binding. A different parameter or declarator can have an unrelated type.
    const next = binding.id.nextSibling;
    const annotated = next?.name === 'TypeAnnotation' || next?.name === 'TypeDef';
    const value = next?.nextSibling;
    const instance =
      value?.name === 'NewExpression' ||
      (value?.name === 'CallExpression' && owner.name === 'AssignStatement');
    const type = annotated ? next.firstChild?.nextSibling : instance ? value.getChild('VariableName') : null;
    owner = type ? local(table, text(doc, type), binding.id.from)?.declaration : value;
  }
  if (!owner) return;
  return table.get(name)?.find((entry) => entry.owner?.from === owner.from && entry.owner.to === owner.to);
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
  if (declaration.name === 'ImportDeclaration' && id.parent?.name === 'ImportGroup') {
    const source = text(doc, declaration.getChild('String')).slice(1, -1);
    const name = text(doc, id.prevSibling?.name === 'as' ? id.prevSibling.prevSibling : id);
    if (/^\.{1,2}\//.test(source)) definition.imported = { source, name };
  }
  return definition;
}

export function definitionAt(state: EditorState, pos: number, side: -1 | 0 | 1 = 0) {
  const tree = syntaxTree(state);
  let node = tree.resolveInner(pos, side);
  if (!side && !identifiers.has(node.name)) {
    node = tree.resolveInner(pos, -1);
    if (!identifiers.has(node.name)) node = tree.resolveInner(pos, 1);
  }
  if (!identifiers.has(node.name) || node.to - node.from > 160) return;
  const doc = state.doc;
  const table = index(tree, doc);
  if (!table) return;
  const name = text(doc, node);
  const entry =
    table.get(name)?.find((b) => b.id.from === node.from) ??
    (node.name === 'PropertyName' ? member(table, doc, node, name) : local(table, name, node.from));
  if (entry) return { from: node.from, to: node.to, definition: describe(doc, entry) };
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

export function namedExport(tree: Tree, doc: Text, name: string) {
  const table = index(tree, doc);
  if (!table || name === 'default') return;
  const localName = listedExport(tree, doc, name);
  const entry = table.get(localName ?? name)?.find(({ declaration, owner, scope }) => {
    if (owner || scope.name !== 'Script' || declaration.name === 'ImportDeclaration') return false;
    const parent = declaration.parent;
    return localName !== undefined || (parent?.name === 'ExportDeclaration' && !parent.getChild('default'));
  });
  return entry && describe(doc, entry);
}
