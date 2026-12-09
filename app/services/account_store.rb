class AccountStore
  include Validation

  SESSION_SECONDS = 14 * 86_400

  def initialize(db)
    @db = db
  end

  def session(cookie)
    return unless cookie && Security::TOKEN.match?(cookie)

    @db.get_first_row(<<~SQL, [Security.digest(cookie), Security.now])
      SELECT users.id, sessions.token FROM sessions JOIN users ON users.id=sessions.user_id
      WHERE sessions.token=? AND sessions.expires_at>?
    SQL
  end

  def new_session(user_id, old_token)
    now = Security.now
    cookie = Security.token
    @db.execute("DELETE FROM sessions WHERE expires_at<=? OR token=?", [now, old_token])
    @db.execute("INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)",
      [Security.digest(cookie), user_id, now + SESSION_SECONDS * 1_000])
    cookie
  end

  def user_view(id)
    account = @db.get_first_row("SELECT id,handle,name FROM users WHERE id=?", [id])
    %w[handle name].each { |field| account[field] = StorageEncryption.decrypt(account.fetch(field), "users", id, field) }
    circles = @db.execute(<<~SQL, [id])
      SELECT circles.id, circles.name, circles.time_zone AS "timeZone", members.role
      FROM members JOIN circles ON circles.id=members.circle_id WHERE members.user_id=?
    SQL
    circles.each do |row|
      circle_id = row.fetch("id")
      row["name"] = StorageEncryption.decrypt(row.fetch("name"), "circles", circle_id, "name")
      row["timeZone"] = StorageEncryption.decrypt(row.fetch("timeZone"), "circles", circle_id, "time_zone")
      row["role"] = StorageEncryption.decrypt(row.fetch("role"), "members", circle_id, id)
    end
    circles.sort_by! { |row| row.fetch("name") }
    { account: account, circles: circles, needsSetup: false }
  end

  def find(handle)
    row = @db.get_first_row("SELECT id,password FROM users WHERE handle_lookup=?", [StorageEncryption.username_lookup(handle)])
    return unless row

    row["password"] = StorageEncryption.decrypt(row.fetch("password"), "users", row.fetch("id"), "password")
    row
  end

  def rename(id, name)
    @db.execute("UPDATE users SET name=? WHERE id=?", [StorageEncryption.encrypt(name, "users", id, "name"), id])
  end

  def create(handle, name, hash)
    lookup = StorageEncryption.username_lookup(handle)
    require!(!@db.get_first_value("SELECT 1 FROM users WHERE handle_lookup=?", [lookup]), 409, "That username is already in use.")
    id = SecureRandom.uuid
    @db.execute("INSERT INTO users (id,handle_lookup,handle,name,password) VALUES (?,?,?,?,?)", [id, lookup,
      StorageEncryption.encrypt(handle, "users", id, "handle"), StorageEncryption.encrypt(name, "users", id, "name"),
      StorageEncryption.encrypt(hash, "users", id, "password")])
    id
  end
end
