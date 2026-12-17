export function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const match = document.getElementById(id);
  if (!match) throw new Error(`Missing element ${id}`);
  return match as T;
}

export const select = (id: string) => element<HTMLSelectElement>(id);
export const button = (id: string) => element<HTMLButtonElement>(id);
export const text = (id: string, value: string) => {
  element(id).textContent = value;
};
export const show = (id: string, visible: boolean) => {
  element(id).hidden = !visible;
};

export function label(node: HTMLElement, value: string) {
  node.setAttribute('aria-label', value);
  node.title = value;
}

export function changeIcon(id: string, name: string) {
  element(id)
    .querySelector('use')!
    .setAttribute('href', '#i-' + name);
}

export function icon(name: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

export function announce(message: string) {
  // Replace the child so repeated messages (such as a mismatch) are announced.
  element('announcements').replaceChildren(document.createTextNode(message));
}
