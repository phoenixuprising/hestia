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
    circles = @db.execute(<<~SQL, [id])
      SELECT circles.id, circles.name, circles.time_zone AS "timeZone", members.role
      FROM members JOIN circles ON circles.id=members.circle_id WHERE members.user_id=?
      ORDER BY circles.name
    SQL
    { account: account, circles: circles, needsSetup: false }
  end

  def create(handle, name, hash)
    require!(!@db.get_first_value("SELECT 1 FROM users WHERE handle=?", [handle]), 409, "That username is already in use.")
    id = SecureRandom.uuid
    @db.execute("INSERT INTO users (id,handle,name,password) VALUES (?,?,?,?)", [id, handle, name, hash])
    id
  end
end
