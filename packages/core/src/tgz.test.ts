// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chartFromTgz, untar } from './tgz';

// A real chart archive from the backend's test data (not in the container build, which tests the web packages only).
const FIXTURE = new URL('../../../backend/internal/chart/testdata/ollama-suse-0.1.23.tgz', import.meta.url);

describe('chart archives', () => {
  it.skipIf(!existsSync(FIXTURE))('loads the chart files from a .tgz', async () => {
    const data = readFileSync(FIXTURE);
    const chart = await chartFromTgz(data);
    expect(chart.metadata.name).toMatch(/^ollama/);
    expect(chart.metadata.version).toBe('0.1.23');
    expect(chart.valuesYaml).toContain('ollama');
  });

  it('reads GNU long names', () => {
    const block = (s: string) => {
      const b = new Uint8Array(512);
      b.set(new TextEncoder().encode(s));
      return b;
    };
    const header = (name: string, size: number, type: string) => {
      const h = new Uint8Array(512);
      h.set(new TextEncoder().encode(name));
      h.set(new TextEncoder().encode(size.toString(8).padStart(11, '0')), 124);
      h[156] = type.charCodeAt(0);
      return h;
    };
    const long = `chart/${'x'.repeat(120)}/values.yaml`;
    const tar = new Uint8Array([...header('././@LongLink', long.length, 'L'), ...block(long), ...header('short', 5, '0'), ...block('a: 1\n'), ...new Uint8Array(1024)]);
    const files = untar(tar, () => true);
    expect([...files.keys()]).toEqual([long]);
    expect(new TextDecoder().decode(files.get(long))).toBe('a: 1\n');
  });
});
