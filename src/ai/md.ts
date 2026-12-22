/** Safe Markdown -> DOM for AI replies (no innerHTML): **bold**, *italic*, `code`, # headings, * / - bullets. */
export function renderInline(text: string): Node[] {
  const out: Node[] = [];
  const re = /(\*\*([^*]+?)\*\*|__([^_]+?)__|`([^`]+?)`|\*([^*\s][^*]*?)\*)/g;
  let last = 0; let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
    let el: HTMLElement;
    if (m[2] !== undefined || m[3] !== undefined) { el = document.createElement('strong'); el.append(...renderInline(m[2] ?? m[3])); }
    else if (m[4] !== undefined) { el = document.createElement('code'); el.textContent = m[4]; }
    else { el = document.createElement('em'); el.append(...renderInline(m[5])); }
    out.push(el); last = re.lastIndex;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

export function renderMarkdown(src: string): HTMLElement {
  const root = document.createElement('div');
  root.className = 'ai-md';
  for (const raw of src.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    let el: HTMLElement;
    let m: RegExpMatchArray | null;
    if (!line.trim()) { el = document.createElement('div'); el.className = 'ai-md-gap'; }
    else if ((m = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/))) { el = document.createElement('div'); el.className = 'ai-md-h ai-md-h' + m[1].length; el.append(...renderInline(m[2].replace(/\s*#+\s*$/, ''))); }
    else if ((m = line.match(/^(\s*)[*\-+•]\s+(.*)$/))) { el = document.createElement('div'); el.className = 'ai-md-li'; el.style.paddingInlineStart = (Math.min(m[1].length, 8) * 6 + 14) + 'px'; el.append(document.createTextNode('• '), ...renderInline(m[2])); }
    else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { el = document.createElement('hr'); }
    else { el = document.createElement('div'); el.className = 'ai-md-p'; el.append(...renderInline(line)); }
    root.append(el);
  }
  return root;
}
