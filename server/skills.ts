import fs from 'node:fs';
import path from 'node:path';

export interface SkillCatalogEntry {
  name: string;
  description: string;
}

export interface SkillDefinition extends SkillCatalogEntry {
  useWhen: string;
  tools: string[];
  body: string;
  fullText: string;
  filePath: string;
}

function parseToolsValue(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const inner =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1).trim() : trimmed;
  if (!inner) return [];
  return inner
    .split(',')
    .map((item) => item.trim().replace(/^["']|["']$/g, ''))
    .filter((item) => item.length > 0);
}

function parseSkillMarkdown(filePath: string, rawText: string): SkillDefinition | null {
  const normalized = rawText.replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);

  const fallbackName = path.basename(filePath, '.md');
  let name = fallbackName;
  let description = '';
  let useWhen = '';
  let tools: string[] = [];
  let body = normalized.trim();

  if (match) {
    const frontmatter = match[1];
    body = match[2].trim();
    for (const line of frontmatter.split('\n')) {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const key = line.slice(0, colonIdx).trim().toLowerCase();
      const value = line
        .slice(colonIdx + 1)
        .trim()
        .replace(/^["']|["']$/g, '');
      if (key === 'name' && value) name = value;
      else if (key === 'description') description = value;
      else if (key === 'use_when') useWhen = value;
      else if (key === 'tools') tools = parseToolsValue(value);
    }
  }

  if (!name) return null;

  return {
    name,
    description: description || `Skill instructions from ${fallbackName}.md`,
    useWhen,
    tools,
    body,
    fullText: normalized.trim(),
    filePath,
  };
}

function getSkillsDir(): string {
  return path.resolve(process.cwd(), 'skills');
}

export function loadAllSkills(): SkillDefinition[] {
  const dir = getSkillsDir();
  if (!fs.existsSync(dir)) return [];

  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const skills: SkillDefinition[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const content = fs.readFileSync(fullPath, 'utf8');
    const parsed = parseSkillMarkdown(fullPath, content);
    if (parsed) skills.push(parsed);
  }
  return skills;
}

/**
 * Returns ONLY name and description for each skill (BLUEPRINT §9).
 * The planner sees only this lightweight catalog and chooses up to 3 skills.
 */
export function listSkillCatalog(): SkillCatalogEntry[] {
  return loadAllSkills().map(({ name, description }) => ({ name, description }));
}

/**
 * Resolves chosen skill names to their full definitions for injection into the
 * worker's system instruction.
 */
export function getSkillsByNames(names: string[]): SkillDefinition[] {
  const all = loadAllSkills();
  const byName = new Map(all.map((skill) => [skill.name, skill]));
  const seen = new Set<string>();
  const resolved: SkillDefinition[] = [];

  for (const rawName of names) {
    const name = rawName.trim();
    if (!name || seen.has(name)) continue;
    const found = byName.get(name);
    if (found) {
      seen.add(name);
      resolved.push(found);
    }
  }
  return resolved;
}
