import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Language, Parser } from 'web-tree-sitter';

const require = createRequire(import.meta.url);
const grammarDir = path.join(path.dirname(require.resolve('@repomix/tree-sitter-wasms/package.json')), 'out');
const languages = new Map();
let initialization;

const extensions = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  py: 'python', java: 'java', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp',
  cs: 'c_sharp', go: 'go', rs: 'rust', rb: 'ruby', php: 'php',
  swift: 'swift', dart: 'dart', sol: 'solidity', css: 'css', vue: 'vue'
};

export const relevance = (text, terms) => {
  const lower = text.toLowerCase();
  return terms.reduce((score, term) => score + (lower.includes(term) ? 1 : 0), 0);
};

const textSections = (source, terms) => {
  const lines = source.split(/\r?\n/);
  const ranges = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!relevance(lines[index], terms)) {
      continue;
    }
    const start = Math.max(0, index - 3);
    const end = Math.min(lines.length, index + 4);
    const previous = ranges[ranges.length - 1];
    if (previous && start <= previous.end) {
      previous.end = end;
    } else {
      ranges.push({ start, end });
    }
  }
  return ranges.map(({ start, end }) => ({
    startLine: start + 1,
    endLine: end,
    kind: 'text',
    content: lines.slice(start, end).join('\n')
  }));
};

export const extractSections = async (filePath, source, terms) => {
  const language = extensions[path.extname(filePath).slice(1).toLowerCase()];
  if (!language) {
    const sections = textSections(source, terms);
    if (!sections.length && relevance(filePath, terms)) {
      const lines = source.split(/\r?\n/).slice(0, 60);
      sections.push({ startLine: 1, endLine: lines.length, kind: 'text', content: lines.join('\n') });
    }
    return { language: null, mode: 'text', sections };
  }
  initialization ||= Parser.init();
  await initialization;
  if (!languages.has(language)) {
    const wasm = fs.readFileSync(path.join(grammarDir, `tree-sitter-${language}.wasm`));
    languages.set(language, await Language.load(wasm));
  }
  const parser = new Parser();
  let tree;
  try {
    parser.setLanguage(languages.get(language));
    tree = parser.parse(source);
    if (tree.rootNode.hasError) {
      return {
        language,
        mode: 'text',
        warning: 'Syntax errors detected; returning text sections instead of AST extraction.',
        sections: textSections(source, terms)
      };
    }
    const nodes = [];
    const stack = [...tree.rootNode.namedChildren];
    const topLevel = new Set(stack.map(node => node.id));
    while (stack.length) {
      const node = stack.pop();
      if (topLevel.has(node.id) || /(?:declaration|definition|_item)$/.test(node.type)) {
        const body = node.childForFieldName('body') ||
          node.namedChildren.find(child => /^(?:block|statement_block|class_body|declaration_list)$/.test(child.type));
        const signature = body ? source.slice(node.startIndex, body.startIndex).trimEnd() : null;
        nodes.push({
          startLine: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          kind: node.type,
          content: node.text,
          signature
        });
      }
      stack.push(...node.namedChildren);
    }
    return { language, mode: 'ast', sections: nodes };
  } finally {
    tree?.delete();
    parser.delete();
  }
};
