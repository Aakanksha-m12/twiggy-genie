// Friendly version guard. Node 22.18+ is required for built-in TypeScript
// type-stripping and the built-in node:sqlite module.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(
    `\nTwiggy Genie needs Node.js 22.18 or newer (you have ${process.versions.node}).\n` +
      "Install the current Node 22 LTS from https://nodejs.org/en/download and run again.\n"
  );
  process.exit(1);
}
