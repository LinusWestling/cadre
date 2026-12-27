/** Animate only a user-initiated pointer expansion, never automatic tree updates. */
export function shouldAnimateChildren(folded: boolean, clickDetail: number) {
  return folded && clickDetail > 0;
}
