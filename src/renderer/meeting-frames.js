// Frame objects survive passage updates and most frame updates. OCR may arrive later.
const cache = new WeakMap();

function features(frame) {
  const { text, textOmitted } = frame;
  let value = cache.get(frame);
  if (!value || value.text !== text || value.textOmitted !== textOmitted) {
    const known = typeof text === 'string' && !textOmitted;
    value = {
      text, textOmitted,
      title: known ? (text.match(/^\s*([^\n]*)/)?.[1] || '').trim().toLowerCase() : null,
      words: known ? new Set(text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || []) : null
    };
    cache.set(frame, value);
  }
  return value;
}

function similar(frame, anchor) {
  if (!anchor || !frame.words || frame.title !== anchor.title) return false;
  if (frame.anchor !== anchor) {
    let shared = 0;
    for (const word of frame.words) if (anchor.words.has(word)) shared++;
    const union = frame.words.size + anchor.words.size - shared;
    frame.same = !union || shared / union >= 0.8;
    frame.anchor = anchor;
  }
  return frame.same;
}

// Compare to the first frame so gradual changes cannot hide a new slide.
export function foldFrames(frames) {
  const groups = [];
  let anchor;
  for (const f of frames) {
    const value = features(f);
    if (similar(value, anchor)) groups.at(-1).push(f);
    else {
      groups.push([f]);
      anchor = value;
    }
  }
  return groups;
}
