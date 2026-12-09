export function pieces(text) {
  return [...text.matchAll(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu)].map(match => ({
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
    word: /[\p{L}\p{N}]/u.test(match[0]),
  }))
}

export function sentences(text) {
  const found = []
  let lineStart = 0
  for (const line of text.split('\n')) {
    let from = 0
    const push = to => {
      const raw = line.slice(from, to)
      const lead = raw.length - raw.trimStart().length
      if (raw.trim()) found.push({ start: lineStart + from + lead, end: lineStart + from + raw.trimEnd().length })
      from = to
    }
    for (const match of line.matchAll(/[.!?…]+["”’»*_)\]]*(?=\s|$)/gu)) push(match.index + match[0].length)
    push(line.length)
    lineStart += line.length + 1
  }
  return found
}
