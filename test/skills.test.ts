import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every skill must satisfy the Agent Skills specification
 * (https://agentskills.io/specification): YAML frontmatter with `name`
 * (1–64 chars, lowercase letters / digits / single hyphens, equal to the
 * directory name) and `description` (1–1024 chars); optional
 * `compatibility` ≤ 500 chars; body recommended under 500 lines.
 *
 * Parsed with a real YAML parser (Bun's), so quoting mistakes that a client
 * would choke on fail here too.
 */

const SKILLS_DIR = new URL('../skills/', import.meta.url).pathname;

function frontmatter(text: string): Record<string, unknown> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m?.[1]) throw new Error('missing frontmatter');
  return Bun.YAML.parse(m[1]) as Record<string, unknown>;
}

const skills = readdirSync(SKILLS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

describe('skills follow the Agent Skills spec', () => {
  test('there is at least one skill', () => {
    expect(skills).toContain('hoko-trade-review');
  });

  for (const dir of skills) {
    test(dir, () => {
      const text = readFileSync(join(SKILLS_DIR, dir, 'SKILL.md'), 'utf8');
      const fm = frontmatter(text);
      const allowed = [
        'name',
        'description',
        'license',
        'compatibility',
        'metadata',
        'allowed-tools',
      ];
      for (const key of Object.keys(fm)) expect(allowed).toContain(key);

      expect(fm.name).toBe(dir);
      expect(String(fm.name)).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(String(fm.name).length).toBeLessThanOrEqual(64);
      expect(typeof fm.description).toBe('string');
      expect(String(fm.description).length).toBeGreaterThan(0);
      expect(String(fm.description).length).toBeLessThanOrEqual(1024);
      if (fm.compatibility !== undefined) {
        expect(String(fm.compatibility).length).toBeLessThanOrEqual(500);
      }
      expect(text.split('\n').length).toBeLessThan(500);

      // Relative links inside the skill must resolve
      for (const [, target] of text.matchAll(/\]\(([^)#:]+)\)/g)) {
        expect(existsSync(join(SKILLS_DIR, dir, target as string))).toBe(true);
      }
    });
  }
});
