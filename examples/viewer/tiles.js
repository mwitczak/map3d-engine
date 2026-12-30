// These scenes upload complete sets of distinct tiles and can commit them in groups.
export function tileGroups(tiles) {
  const groups = [];
  for (let i = 0; i < tiles.length; i += 32) groups.push(tiles.slice(i, i + 32));
  return groups;
}
