import { updateAccessors } from "../env/accessors";

// Varlock auto-generates types immediately before handing off to the command.
// Replace this process so signals and exit status still belong to that command.
const [outputs, command, ...args] = process.argv.slice(2);
updateAccessors(JSON.parse(outputs));
const executable = Bun.which(command);
if (!executable) {
  console.error(`Command not found: ${command}`);
  process.exit(127);
}
process.execve!(executable, [command, ...args]);
