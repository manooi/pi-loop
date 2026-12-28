// The docs step of pil merge / pil ship: an agent writes what is worth keeping from
// the work folder (spec, plan, progress) into the project's own docs, the project's
// way, and pil commits it on the branch before the history is rebuilt.
// Not built yet (plan/06-ship.md, Part 2): it writes nothing.
//   root: the feature's checkout (its worktree, or the plain checkout for pil ship)
//   work: the folder name (NNN-slug); dir: its absolute path
//   plan: the feature's plan (tasks with their commit subjects)
// → { files: [paths changed, repo-relative] }; when it commits, it does so on the
//   branch checked out in root, so the rebuild folds it in (merge.doc-commit).
export async function writeDocs({ root, work, dir, plan }) {
  return { files: [] };
}
