// Shared, HTML-free Markdown subset for static and dynamic catalog pages.
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text) => text.replace(/[&<>"']/g, (character) => escapes[character]);

export function safeMediaUrl(value) {
  if (typeof value !== 'string') return null;
  if (/^\/(?!\/)[^\\\s<>"']*$/.test(value)) return value;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function trailerEmbedUrl(value) {
  const safe = safeMediaUrl(value);
  if (!safe || safe.startsWith('/')) return null;
  const url = new URL(safe);
  const host = url.hostname.replace(/^www\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  let youtube;
  if (host === 'youtu.be') youtube = parts[0];
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    youtube = parts[0] === 'embed' ? parts[1] : url.searchParams.get('v');
  }
  if (/^[A-Za-z0-9_-]{11}$/.test(youtube || '')) {
    return `https://www.youtube-nocookie.com/embed/${youtube}?rel=0&modestbranding=1`;
  }
  const vimeo = host === 'vimeo.com' ? parts[0] : host === 'player.vimeo.com' && parts[0] === 'video' ? parts[1] : null;
  return /^\d+$/.test(vimeo || '') ? `https://player.vimeo.com/video/${vimeo}?dnt=1` : null;
}

function inline(text) {
  let output = '';
  let end = 0;
  const tokens = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  for (const token of text.matchAll(tokens)) {
    output += escape(text.slice(end, token.index));
    end = token.index + token[0].length;
    const [, code, bold, italic, label, href] = token;
    if (code) output += `<code>${escape(code)}</code>`;
    else if (bold) output += `<strong>${escape(bold)}</strong>`;
    else if (italic) output += `<em>${escape(italic)}</em>`;
    else {
      const url = safeMediaUrl(href);
      output += url ? `<a href="${escape(url)}" rel="noopener">${escape(label)}</a>` : escape(label);
    }
  }
  return output + escape(text.slice(end));
}

export function renderMarkdown(markdown, { breaks = false } = {}) {
  const output = [];
  let list = null;
  let paragraph = [];
  const flushParagraph = () => {
    if (paragraph.length) output.push(`<p>${paragraph.map(inline).join(breaks ? '<br>' : ' ')}</p>`);
    paragraph = [];
  };
  const closeList = () => {
    if (list) output.push(`</${list}>`);
    list = null;
  };
  for (const raw of String(markdown || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      flushParagraph();
      closeList();
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    const item = line.match(/^([-*+]|\d+[.)])\s+(.+)$/);
    if (heading) {
      flushParagraph();
      closeList();
      const level = Math.min(6, Math.max(3, heading[1].length + 1));
      output.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (item) {
      flushParagraph();
      const kind = /^\d/.test(item[1]) ? 'ol' : 'ul';
      if (list !== kind) {
        closeList();
        list = kind;
        output.push(`<${list}>`);
      }
      output.push(`<li>${inline(item[2])}</li>`);
    } else {
      closeList();
      paragraph.push(line);
    }
  }
  flushParagraph();
  closeList();
  return output.join('\n');
}
