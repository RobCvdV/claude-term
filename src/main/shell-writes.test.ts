import { describe, expect, it } from 'vitest'
import { shellWrites, writtenPaths } from './shell-writes'

const HOME = '/Users/me'
const APP = `${HOME}/Dev/app`
const LIB = `${HOME}/Dev/lib`
const at = (command: string): string[] => shellWrites(command, APP, HOME)

describe('shellWrites', () => {
  it.each([
    ['git commit -am x', APP],
    [`git -C ${LIB} commit -m "a; b"`, LIB],
    ['git -C ../lib pull -q --ff-only', LIB],
    ['cd ~/Dev/lib && git switch main', LIB],
    [`cd "${LIB}"\ngit stash`, LIB],
    ['D=$HOME/Dev/lib; cd $D; git checkout main', LIB],
    ['(cd ../lib && npm ci) 2>&1 | tail -3', LIB],
    ['npm --prefix ../lib install', LIB],
    ["sed -i '' 's/a/b/' ../lib/x.ts", `${LIB}/x.ts`],
    ['echo hi >> ../lib/x.ts', `${LIB}/x.ts`],
    ['echo hi>../lib/x.ts', `${LIB}/x.ts`],
    ['cp a.ts ../lib/a.ts', `${LIB}/a.ts`],
    ['cat x | tee ../lib/x', `${LIB}/x`],
    ['if true; then rm -rf ../lib/dist; fi', `${LIB}/dist`],
    ['cd ../lib && npx prettier --write src', `${LIB}/src`],
    [`bash -c 'cd ${LIB} && git pull'`, LIB],
    ['find ../lib -name "*.js" -delete', LIB],
    ['cd ../lib && grep -rl a src | xargs sed -i "" s/a/b/', LIB],
    ['for d in ../x ../lib; do git -C $d merge -q origin/main && echo "$d"; done', LIB],
    ['git worktree remove --force ../lib', LIB],
    ['(cd ../lib && V=$(git rev-parse HEAD) && git reset --hard)', LIB],
    ['OUT=$(git -C ../lib merge main)', LIB],
    [`cat > ../lib/x.ts <<'E'\nconst a = 1 > 0\nE\nls`, `${LIB}/x.ts`],
    [`python3 - <<'E'\nopen('${LIB}/x.ts','w').write(s)\nE`, `${LIB}/x.ts`],
    [`node -e "fs.writeFileSync('${LIB}/x', '')"`, `${LIB}/x`]
  ])('%s', (command, path) => {
    expect(at(command)).toContain(path)
  })

  it.each([
    `cat ${LIB}/x.ts`,
    'cd ../lib && git status -sb && git log --oneline -3 | head',
    'git -C ../lib fetch -q; git -C ../lib diff > /dev/null 2>&1',
    'git -C ../lib worktree add -b x ../lib-2 origin/main',
    'grep -rn "rm -rf" ../lib 2>/dev/null | head',
    'sed -n 1,20p ../lib/x.ts',
    'cd ../lib && npm test',
    'git -C ../lib push -u origin x && git -C ../lib branch -D y',
    '(cd ../lib && git status); git commit -am x; touch y',
    `python3 -c "print(open('${LIB}/x.ts').read())"`,
    `cp ${LIB}/a.ts .`,
    'echo "a > b; git commit" # git pull'
  ])('only reads there: %s', (command) => {
    expect(at(command).filter((p) => p.startsWith(LIB))).toEqual([])
  })

  it('takes quoted text and here-documents for text', () => {
    expect(at('echo "a > b; git commit" # git pull')).toEqual([])
    expect(at("git log --grep 'x' <<'E'\ngit pull\nrm -rf ../lib\nE")).toEqual([])
  })

  it('goes by no path it cannot know', () => {
    expect(at('for d in $(ls); do git -C "$d" pull; rm "$d/x"; done')).toEqual([])
    expect(at('cd "$1" && git pull && touch x')).toEqual([])
  })
})

describe('writtenPaths', () => {
  it("takes an edit's file, and a command's from where it runs", () => {
    expect(writtenPaths('Edit', { file_path: `${LIB}/x` }, APP, HOME)).toEqual([`${LIB}/x`])
    expect(writtenPaths('NotebookEdit', { notebook_path: '/n' }, APP, HOME)).toEqual(['/n'])
    expect(writtenPaths('Bash', { command: 'touch x' }, LIB, HOME)).toEqual([`${LIB}/x`])
    expect(writtenPaths('Bash', {}, LIB, HOME)).toEqual([])
  })
})
