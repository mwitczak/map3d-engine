/** Turn an independently authored format-1 pack and rules into SDK inputs. */
export async function author(engine, { pack, program }, preset = 'default', profile = 'medium') {
  const source = await engine.packSource(JSON.stringify(pack), 2);
  const { text: rules, sha256: rulesHash } = await engine.packSource(JSON.stringify(program));
  const manifest = { format: 1, generator: 1, packId: pack.id, packHash: source.sha256, minEngine: '0.4.0',
    preset, profile, rules, rulesHash };
  return { manifest, source };
}
