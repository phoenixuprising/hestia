import { randomUUID } from "node:crypto";
import { builtins } from "../web/common/plugins.mjs";
import { sampleCircle } from "../web/common/sample-circle.mjs";
import { openDatabase, transaction } from "./database.mjs";
import { handleFrom } from "./security.mjs";

const name = "Northside Mutual Aid (Sample)";
const timeZone = "America/Denver";
const usage = "Usage: npm run seed -- <existing-username>";

function seed(db, handle) {
  return transaction(db, () => {
    const owner = db.prepare("SELECT id, name FROM users WHERE handle=? AND password<>''").get(handle);
    if (!owner) throw new Error("No account with that username. Complete setup or join a circle first.");
    const circleId = "sample-" + owner.id;
    if (db.prepare("SELECT 1 FROM circles WHERE id=?").get(circleId)) return false;

    const organizer = { ...owner, role: "organizer" };
    const plugins = builtins.map(plugin => ({ ...plugin, defaultEnabled: true }));
    const { workspace, members } = sampleCircle(plugins, organizer, timeZone);
    const identities = new Map([[owner.id, owner.id]]);
    const insertUser = db.prepare("INSERT INTO users (id,handle,name,password) VALUES (?,?,?,'')");
    for (const member of members.slice(1)) {
      const id = randomUUID();
      insertUser.run(id, "sample-" + id.replaceAll("-", "").slice(0, 25), member.name);
      identities.set(member.id, id);
    }

    for (const record of workspace.records) record.author = identities.get(record.author);
    for (const signup of workspace.commitments) signup.member = identities.get(signup.member);
    for (const message of workspace.messages) message.author = identities.get(message.author);

    db.prepare("INSERT INTO circles (id,name,time_zone,workspace) VALUES (?,?,?,?)")
      .run(circleId, name, timeZone, JSON.stringify(workspace));
    const addMember = db.prepare("INSERT INTO members (circle_id,user_id,role) VALUES (?,?,?)");
    for (const member of members) addMember.run(circleId, identities.get(member.id), member.role);
    return true;
  });
}

function main(args) {
  if (args.length !== 1 || args[0] === "--help" || args[0] === "-h") {
    console.log(usage);
    if (args.length !== 1) process.exitCode = 1;
    return;
  }
  process.umask(0o077);
  const handle = handleFrom(args[0]);
  const db = openDatabase({ existing: true });
  try {
    const created = seed(db, handle);
    console.log(created ? "Created " + name + "." : "A sample circle already exists for " + handle + ".");
  } finally {
    db.close();
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error("Seeding failed: " + error.message);
  process.exitCode = 1;
}
