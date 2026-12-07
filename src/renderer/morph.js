// morph(din, spre): aduce elementul existent `din` la forma lui `spre` (construit din nou), schimbând pe loc doar
// ce diferă: textele, atributele, copiii. Lista torrentelor vine din nou în fiecare secundă cât se descarcă ceva;
// înlocuit cu totul, rândul de sub mouse își pierdea hover-ul și își relua tranzițiile (pâlpâia), iar bara de
// progres sărea în loc să alunece. Întoarce elementul păstrat (sau `spre`, dacă era alt fel de element).
(function (root) {
  // handlerele puse ca proprietăți (onclick = …) vin de la elementul nou, cu datele lui
  const HANDLERS = ['onclick', 'ondblclick', 'oncontextmenu', 'onkeydown', 'oninput', 'onchange'];

  function morph(from, to) {
    if (from === to) return from;
    if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) {
      if (from.parentNode) from.parentNode.replaceChild(to, from);
      return to;
    }
    if (from.nodeType === 3 || from.nodeType === 8) {
      if (from.data !== to.data) from.data = to.data;
      return from;
    }
    for (const a of [...from.attributes]) if (!to.hasAttribute(a.name)) from.removeAttribute(a.name);
    for (const a of [...to.attributes]) if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
    for (const p of HANDLERS) if (from[p] !== to[p] && (from[p] || to[p])) from[p] = to[p] || null;
    morphChildren(from, [...to.childNodes]);
    return from;
  }

  // copiii lui `parent` aduși la lista `fresh`, pe poziții (cei potriviți rămân aceleași elemente)
  function morphChildren(parent, fresh) {
    const old = [...parent.childNodes];
    for (let i = 0; i < fresh.length; i++) {
      if (i < old.length) morph(old[i], fresh[i]);
      else parent.appendChild(fresh[i]);
    }
    for (let i = fresh.length; i < old.length; i++) if (old[i].parentNode === parent) parent.removeChild(old[i]);
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { morph, morphChildren };
  else root.trullyMorph = { morph, morphChildren };
})(typeof window !== 'undefined' ? window : globalThis);
