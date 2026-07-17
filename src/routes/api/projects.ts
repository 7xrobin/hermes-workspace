/**
 * AI-OS Projects API (additive, command-center customization).
 *
 * Reads ~/Dev/Projects (and subfolders of Projects/kyron) and returns a card
 * model per project: git branch / last commit / dirty status + the README's
 * first paragraph. The Kyron umbrella card also gets related vault sections
 * parsed from ~/Dev/Brain/INDEX.md.
 *
 * Safety rails (per AI-OS constraints):
 *  - git is only ever invoked inside ~/Dev/Projects/* — never in ~/Dev/Brain.
 *  - ~/Dev/Brain is read-only here (INDEX.md is read, nothing else touched).
 *  - Path traversal is fenced: we only descend one/two known levels.
 */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createFileRoute } from '@tanstack/react-router'
import { json } from '@tanstack/react-start'
import { isAuthenticated } from '../../server/auth-middleware'

const execFileAsync = promisify(execFile)

const HOME = os.homedir()
const PROJECTS_ROOT = path.join(HOME, 'Dev', 'Projects')
const KYRON_DIR = path.join(PROJECTS_ROOT, 'kyron')
const BRAIN_INDEX = path.join(HOME, 'Dev', 'Brain', 'INDEX.md')

type GitInfo = {
  isRepo: boolean
  branch: string | null
  lastCommit: { hash: string; subject: string; relative: string } | null
  dirtyCount: number
}

type ProjectCard = {
  name: string
  path: string
  group: 'root' | 'kyron'
  isKyronUmbrella: boolean
  git: GitInfo
  readme: string | null
  vaultLinks?: Array<{ topic: string; location: string; notes: string }>
}

const US = '\u001f' // unit separator for safe git --format parsing

async function git(cwd: string, args: Array<string>): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    timeout: 5000,
    maxBuffer: 1024 * 1024,
  })
  return stdout.trim()
}

async function readGitInfo(dir: string): Promise<GitInfo> {
  const empty: GitInfo = {
    isRepo: false,
    branch: null,
    lastCommit: null,
    dirtyCount: 0,
  }
  try {
    const inside = await git(dir, ['rev-parse', '--is-inside-work-tree'])
    if (inside !== 'true') return empty
  } catch {
    return empty
  }

  const info: GitInfo = { ...empty, isRepo: true }

  try {
    info.branch = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])
  } catch {
    /* detached / no commits */
  }
  try {
    const raw = await git(dir, ['log', '-1', `--format=%h${US}%s${US}%cr`])
    const [hash, subject, relative] = raw.split(US)
    if (hash) info.lastCommit = { hash, subject: subject ?? '', relative: relative ?? '' }
  } catch {
    /* no commits yet */
  }
  try {
    const status = await git(dir, ['status', '--porcelain'])
    info.dirtyCount = status ? status.split('\n').filter(Boolean).length : 0
  } catch {
    /* ignore */
  }
  return info
}

/** First real paragraph of a README: skips frontmatter, headings, badges, HTML. */
async function readReadmeParagraph(dir: string): Promise<string | null> {
  let entries: Array<string>
  try {
    entries = await fs.readdir(dir)
  } catch {
    return null
  }
  const readmeName = entries.find((e) => /^readme(\.md|\.markdown|\.txt)?$/i.test(e))
  if (!readmeName) return null

  let content: string
  try {
    content = await fs.readFile(path.join(dir, readmeName), 'utf8')
  } catch {
    return null
  }

  // Strip YAML frontmatter.
  content = content.replace(/^---\n[\s\S]*?\n---\n/, '')

  const lines = content.split('\n')
  const paragraph: Array<string> = []
  for (const line of lines) {
    const t = line.trim()
    if (paragraph.length === 0) {
      // still hunting for the first real prose line
      if (!t) continue
      if (t.startsWith('#')) continue // headings
      if (/^!\[/.test(t) || /^\[!\[/.test(t)) continue // badges/images
      if (/^<[a-z/]/i.test(t)) continue // raw HTML blocks
      if (/^[-=*_]{3,}$/.test(t)) continue // horizontal rules
      paragraph.push(t)
    } else {
      if (!t) break // paragraph ends at blank line
      paragraph.push(t)
    }
  }
  if (paragraph.length === 0) return null
  const text = paragraph.join(' ').replace(/\s+/g, ' ').trim()
  return text.length > 320 ? `${text.slice(0, 317)}…` : text
}

/** Parse the Sources-of-truth table in Brain/INDEX.md for kyron-vault rows. */
async function readKyronVaultLinks(): Promise<
  Array<{ topic: string; location: string; notes: string }>
> {
  let md: string
  try {
    md = await fs.readFile(BRAIN_INDEX, 'utf8')
  } catch {
    return []
  }
  const links: Array<{ topic: string; location: string; notes: string }> = []
  for (const line of md.split('\n')) {
    if (!line.trim().startsWith('|')) continue
    const cells = line.split('|').map((c) => c.trim())
    // table rows look like: | topic | location | notes |
    if (cells.length < 4) continue
    const [, topic, location, notes] = cells
    if (!topic || topic.startsWith('---') || /^Question about/i.test(topic)) continue
    if (/kyron/i.test(topic) || /kyron/i.test(location)) {
      links.push({ topic, location, notes: notes ?? '' })
    }
  }
  return links
}

async function listDirs(root: string): Promise<Array<string>> {
  try {
    const entries = await fs.readdir(root, { withFileTypes: true })
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

async function buildCard(
  dir: string,
  name: string,
  group: 'root' | 'kyron',
  isKyronUmbrella: boolean,
): Promise<ProjectCard> {
  const [gitInfo, readme] = await Promise.all([
    readGitInfo(dir),
    readReadmeParagraph(dir),
  ])
  const card: ProjectCard = {
    name,
    path: dir,
    group,
    isKyronUmbrella,
    git: gitInfo,
    readme,
  }
  if (isKyronUmbrella) {
    card.vaultLinks = await readKyronVaultLinks()
  }
  return card
}

export const Route = createFileRoute('/api/projects')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isAuthenticated(request)) {
          return json({ error: 'Unauthorized' }, { status: 401 })
        }

        const rootNames = await listDirs(PROJECTS_ROOT)
        const kyronSubNames = rootNames.includes('kyron')
          ? await listDirs(KYRON_DIR)
          : []

        const rootCards = await Promise.all(
          rootNames.map((name) =>
            buildCard(
              path.join(PROJECTS_ROOT, name),
              name,
              'root',
              name === 'kyron',
            ),
          ),
        )
        const kyronCards = await Promise.all(
          kyronSubNames.map((name) =>
            buildCard(path.join(KYRON_DIR, name), name, 'kyron', false),
          ),
        )

        return json({
          projectsRoot: PROJECTS_ROOT,
          brainIndexFound: (await readKyronVaultLinks()).length > 0,
          root: rootCards,
          kyron: kyronCards,
          checkedAt: Date.now(),
        })
      },
    },
  },
})
