// These scenes upload complete sets of distinct tiles and can commit them in groups.
export function tileGroups(tiles) {
  const groups = [];
  for (let i = 0; i < tiles.length; i += 32) groups.push(tiles.slice(i, i + 32));
  return groups;
}

// For generated, single-use arrays. Release each batch while later ones upload.
export function* consumeTiles(tiles) {
  for (let i = 0; i < tiles.length; i += 4) {
    const group = tiles.slice(i, i + 4);
    tiles.fill(undefined, i, i + 4);
    yield group;
  }
  tiles.length = 0;
}
