class ApiController < ActionController::API
  include Validation

  wrap_parameters false
  before_action { response.headers["Cache-Control"] = "no-store" }
  rescue_from DomainError do |error|
    render json: { error: error.message }, status: error.status
  end
  rescue_from ActiveRecord::StatementTimeout, ActiveRecord::LockWaitTimeout,
    ActiveRecord::Deadlocked, ActiveRecord::SerializationFailure do
    render json: { error: "The database is busy. Try again shortly." }, status: 503
  end

  def show_session
    payload = Database.with_connection do |db|
      session = account_session(db)
      if session
        AccountStore.new(db).user_view(session["id"])
      else
        { account: nil, circles: [], needsSetup: Security.setup_required?(db) }
      end
    end
    render json: payload
  end

  def login
    handle, password = credentials(first_use: false)
    user = Database.with_connection { |db| db.get_first_row("SELECT id,password FROM users WHERE handle=?", [handle]) }
    require!(Security.match_password?(password, user&.fetch("password")), 401, "Username or password is incorrect.")
    cookie, payload = Database.write do |db|
      store = AccountStore.new(db)
      id = user.fetch("id")
      [store.new_session(id, account_session(db)&.fetch("token")), store.user_view(id)]
    end
    set_cookie(cookie)
    render json: payload
  end

  def setup = create_account(setup: true)
  def register = create_account(setup: false)

  def profile
    write_account do |db, store, session|
      ProfileStore.new(db).update(session.fetch("id"), input)
      store.user_view(session["id"])
    end
  end

  def account_encryption_key
    write_account do |db, store, session|
      require!(input.keys == ["publicKey"], 400, "An encryption public key is required.")
      AccountEncryption.new(db).register(session.fetch("id"), input.fetch("publicKey"))
      store.user_view(session.fetch("id"))
    end
  end

  def logout
    write_account do |db, _store, session|
      db.execute("DELETE FROM sessions WHERE token=?", [session["token"]])
      { ok: true }
    end
    set_cookie("", max_age: 0)
  end

  def accept_invite
    write_account do |db, store, session|
      id = session["id"]
      Security.throttle!("invite:#{id}", 12, 15 * 60)
      circles = CircleStore.new(db)
      selected = circles.use_invite(circles.valid_invite(input["code"]), id, input)
      store.user_view(id).merge(selectedCircle: selected)
    end
  end

  def invite_keys
    Security.throttle!("invite-keys", 120, 60)
    payload = Database.with_connection { |db| CircleStore.new(db).invite_keys(input["code"]) }
    render json: payload
  end

  def create_circle
    write_account do |db, store, session|
      id = session["id"]
      selected = CircleStore.new(db).create(id, input)
      store.user_view(id).merge(selectedCircle: selected)
    end
  end

  def show_circle
    payload = Database.with_connection do |db|
      id = require_session(db)["id"]
      store = CircleStore.new(db)
      view = nil
      db.transaction(:deferred) { view = store.view(store.membership(params[:id], id), id) }
      view
    end
    render json: payload
  end

  def change_circle
    write_circle { |store, row, id| store.change(row, id, input) }
  end

  def save_activity
    write_circle do |store, row, id|
      store.change(row, id, input.merge("operation" => "record.save"))
    end
  end

  def activity_key
    write_circle(organizer: true) do |store, row, id|
      { circle: store.initialize_activity_key(row, id, input["key"]) }
    end
  end

  def send_message
    write_circle do |store, row, id|
      store.change(row, id, input.merge("operation" => "message.send"))
    end
  end

  def public_distro
    render json: Database.with_connection { |db| with_public_distro(db) { |store| store.public_view(params[:distro]) } }
  end

  def change_public_distro
    Security.throttle!("public-distro:#{request.remote_ip}", 40, 60)
    payload = Database.write do |db|
      with_public_distro(db) do |store, workspace|
        result = store.change(input.merge("id" => params[:distro]))
        db.execute("UPDATE circles SET workspace=? WHERE id=?", [JSON.generate(workspace), params[:circle]])
        result.merge(distro: store.public_view(params[:distro]))
      end
    end
    render json: payload
  end

  def public_listings
    payload = Database.with_connection do |db|
      PublicationStore.new(db).browse(params[:after], calendar: params[:calendar] == "1")
    end
    render json: payload
  end

  def public_listing
    render json: Database.with_connection { |db| PublicationStore.new(db).find(params[:key]) }
  end

  def publish
    write_circle(organizer: true) do |store, row, id|
      { circle: store.publish(row, id, params[:key], input) }
    end
  end

  def unpublish
    write_circle(organizer: true) do |store, row, id|
      { circle: store.unpublish(row, id, params[:key]) }
    end
  end

  def settings
    write_circle(organizer: true) do |store, row, id, accounts|
      updated = store.settings(row, input)
      accounts.user_view(id).merge(circle: store.view(updated, id))
    end
  end

  def invite
    write_circle(organizer: true) do |store, row, id|
      store.new_invite(row["id"], input).merge(circle: store.view(row, id))
    end
  end

  def revoke_invite
    write_circle(organizer: true) do |store, row, id|
      store.revoke_invite(row["id"], params[:key])
      { circle: store.view(row, id) }
    end
  end

  def remove_member
    write_circle(organizer: true) do |store, row, id|
      updated = store.remove_member(row, id, params[:key], input["rotation"])
      { circle: store.view(updated, id) }
    end
  end

  def missing
    require!(%w[GET POST].include?(request.method), 405, "Method not allowed.")
    Database.with_connection { |db| require_session(db) }
    raise DomainError.new(404, "API route not found.")
  end

  private

  def with_public_distro(db)
    raw = db.get_first_value("SELECT workspace FROM circles WHERE id=?", [params[:circle]])
    require!(raw, 404, "Distro not found.")
    workspace = JSON.parse(raw)
    store = DistroStore.new(workspace, account_session(db)&.fetch("id"), nil, public_access: true)
    yield store, workspace
  end

  def input = request.env.fetch("hestia.input")

  def credentials(first_use:)
    Security.throttle!("auth", 120, 60)
    handle = Security.handle(input["handle"])
    Security.throttle!("handle:#{handle}", 12, 15 * 60)
    [handle, Security.password(input["password"], first_use: first_use)]
  end

  def create_account(setup:)
    handle, password = credentials(first_use: true)
    require!((input.keys & %w[name circleName timeZone]).empty?, 400, "Send encrypted account and circle details.")
    Database.with_connection do |db|
      if setup
        require!(Security.setup_required?(db) && Security.bootstrap_matches?(input["code"]), 403,
          "First-run setup requires the server's setup code.")
      else
        CircleStore.new(db).valid_invite(input["code"])
      end
    end
    hash = Security.hash_password(password)
    cookie, payload = Database.write do |db|
      accounts = AccountStore.new(db)
      circles = CircleStore.new(db)
      require!(Security.setup_required?(db), 409, "First-run setup is already complete.") if setup
      invite = circles.valid_invite(input["code"]) unless setup
      old_session = account_session(db)
      id = accounts.create(handle, hash)
      AccountEncryption.new(db).register(id, input["publicKey"])
      ProfileStore.new(db).save_account(id, input["profile"])
      selected = if setup
        circles.create(id, input["circle"])
      else
        circles.use_invite(invite, id, input)
      end
      [accounts.new_session(id, old_session&.fetch("token")), accounts.user_view(id).merge(selectedCircle: selected)]
    end
    set_cookie(cookie)
    render json: payload
  end

  def account_session(db)
    AccountStore.new(db).session(request.cookies[Security.cookie])
  end

  def require_session(db)
    session = account_session(db)
    require!(session, 401, "Sign in to continue.")
    session
  end

  def set_cookie(value, max_age: AccountStore::SESSION_SECONDS)
    response.set_cookie(Security.cookie, value: value, path: "/", httponly: true,
      same_site: :strict, secure: Security.secure?, max_age: max_age)
  end

  def write_account
    payload = Database.write { |db| yield db, AccountStore.new(db), require_session(db) }
    render json: payload
  end

  def write_circle(organizer: false)
    write_account do |db, accounts, session|
      store = CircleStore.new(db)
      id = session["id"]
      row = store.membership(params[:id], id)
      require!(row["role"] == "organizer", 403, "Only organizers can manage the circle.") if organizer
      yield store, row, id, accounts
    end
  end
end
