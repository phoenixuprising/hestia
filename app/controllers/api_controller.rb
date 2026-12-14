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
    require!(input.keys.sort == %w[handle password], 400, "Send a username and password.")
    handle, password = credentials(first_use: false)
    user = Database.with_connection { |db| AccountStore.new(db).find(handle) }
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
    write_account do |_db, store, session|
      require!(input.keys == ["name"], 400, "Only the display name can be changed.")
      name = text(input["name"], 60, "Display name", required: true)
      store.rename(session.fetch("id"), name)
      store.user_view(session["id"])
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
      require!(input.keys == ["code"], 400, "Send an invitation code.")
      selected = circles.use_invite(circles.valid_invite(input["code"]), id)
      store.user_view(id).merge(selectedCircle: selected)
    end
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

  def preview_calendar_feed
    member_id = calendar_feed_organizer
    require!(input.keys == ["url"] && request.query_parameters.empty?, 400, "Send only a calendar feed URL.")
    Security.throttle!("calendar-preview:#{member_id}", 20, 60)
    result = nil
    failure = nil
    begin
      result = CalendarFeedPreview.parse(CalendarFeedFetcher.fetch(input["url"]))
    rescue CalendarFeedFetcher::Error => error
      failure = error
    end
    calendar_feed_organizer
    raise failure if failure
    require!(result.kind != :html, 422, "This link opens a webpage or sign-in page, not a calendar feed.")
    require!(result.error != :too_large, 413, "Calendar feed is too large.")
    require!(result.kind == :calendar, 422, "This link does not contain a valid iCalendar feed.")
    name = result.display_name.to_s
    name = "" if name.match?(%r{(?:https?|webcal)://}i) || (input["url"].is_a?(String) && name.include?(input["url"]))
    render json: { name: name }
  end

  def create_calendar_feed
    member_id = calendar_feed_organizer
    require!((input.keys - %w[name url visibility]).empty? && %w[name url].all? { |key| input.key?(key) } && request.query_parameters.empty?, 400, "Send a calendar feed URL, source name and visibility.")
    require!(!input.key?("visibility") || %w[private public].include?(input["visibility"]), 400, "Choose Private or Public visibility.")
    url = text(input["url"], 4096, "Calendar feed URL", required: true)
    zone = Database.with_connection do |db|
      row = CircleStore.new(db).membership(params[:id], member_id)
      require!(row["role"] == "organizer", 403, "Only organizers can manage the circle.")
      store = CalendarFeedStore.new(db, row.fetch("id"))
      store.validate_name(input["name"], url: url)
      store.check_capacity!
      row.fetch("time_zone")
    end
    Security.throttle!("calendar-save:#{member_id}", 20, 60)
    events = failure = nil
    begin
      events = CalendarFeedSchedule.load(url, time_zone: zone)
    rescue DomainError => error
      failure = error
    end
    write_circle(organizer: true) do |store, row, id, _accounts, db|
      raise failure if failure
      require!(row.fetch("time_zone") == zone, 409, "Circle time zone changed. Check the calendar again.")
      CalendarFeedStore.new(db, row.fetch("id")).create(url, input["name"], events, input.fetch("visibility", "private"))
      { circle: store.view(row, id) }
    end
  end

  def calendar_feed_details
    payload = Database.with_connection do |db|
      id = require_session(db).fetch("id")
      row = CircleStore.new(db).membership(params[:id], id)
      require!(row["role"] == "organizer", 403, "Only organizers can manage the circle.")
      require!(request.query_parameters.empty?, 400, "Open calendar feed details without query parameters.")
      CalendarFeedStore.new(db, row.fetch("id")).details(params[:key])
    end
    render json: payload
  end

  def refresh_calendar_feed
    member_id = calendar_feed_organizer
    require!(input.empty? && request.query_parameters.empty?, 400, "Send an empty refresh request.")
    Security.throttle!("calendar-refresh:#{member_id}", 20, 60)
    Security.throttle!("calendar-refresh-feed:#{params[:id]}:#{params[:key]}", 1, 60)
    claim = Database.write do |db|
      id = require_session(db).fetch("id")
      row = CircleStore.new(db).membership(params[:id], id)
      require!(row["role"] == "organizer", 403, "Only organizers can manage the circle.")
      CalendarFeedRefresh.claim(db, circle_id: row.fetch("id"), id: params[:key])
    end
    require!(claim, 404, "Calendar feed not found.")
    result = CalendarFeedRefresh.fetch(claim)
    write_circle(organizer: true) do |store, row, id, _accounts, db|
      CalendarFeedRefresh.finish(db, claim, result)
      { circle: store.view(row, id) }
    end
  end

  def edit_calendar_feed
    write_circle(organizer: true) do |store, row, id, _accounts, db|
      require!((input.keys - %w[name visibility]).empty? && input.key?("name") && request.query_parameters.empty?, 400, "Send a source name and visibility.")
      require!(!input.key?("visibility") || %w[private public].include?(input["visibility"]), 400, "Choose Private or Public visibility.")
      CalendarFeedStore.new(db, row.fetch("id")).rename(params[:key], input["name"], input["visibility"])
      { circle: store.view(row, id) }
    end
  end

  def remove_calendar_feed
    write_circle(organizer: true) do |store, row, id, _accounts, db|
      require!(input.empty? && request.query_parameters.empty?, 400, "Send an empty removal request.")
      CalendarFeedStore.new(db, row.fetch("id")).remove(params[:key])
      { circle: store.view(row, id) }
    end
  end

  def change_circle
    write_circle { |store, row, id| store.change(row, id, input) }
  end

  def save_activity
    write_circle do |store, row, id|
      store.change(row, id, input.merge("operation" => "record.save"))
    end
  end

  def circle_distro
    payload = Database.with_connection do |db|
      member_id = require_session(db)["id"]
      row = CircleStore.new(db).membership(params[:id], member_id)
      store = DistroStore.new(JSON.parse(row.fetch("workspace")), member_id, row.fetch("role"))
      store.page_view(params[:distro], target: params[:target], calendar: params[:calendar] == "1")
    end
    render json: payload
  end

  def public_distro
    payload = Database.with_connection do |db|
      with_public_distro(db) do |store|
        if params[:page] == "1"
          store.page_view(params[:distro], target: params[:target], calendar: params[:calendar] == "1")
        else
          store.public_view(params[:distro])
        end
      end
    end
    render json: payload
  end

  def change_public_distro
    Security.throttle!("public-distro:#{request.remote_ip}", 40, 60)
    payload = Database.write do |db|
      with_public_distro(db) do |store, workspace|
        result = store.change(input.merge("id" => params[:distro]))
        CircleStore.new(db).save_workspace(params[:circle], workspace)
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
      require!(input.empty?, 400, "Send an empty invitation-revocation request.")
      store.revoke_invite(row["id"], params[:key])
      { circle: store.view(row, id) }
    end
  end

  def remove_member
    write_circle(organizer: true) do |store, row, id|
      require!(input.empty?, 400, "Send an empty member-removal request.")
      updated = store.remove_member(row, id, params[:key])
      { circle: store.view(updated, id) }
    end
  end

  def missing
    require!(%w[GET POST].include?(request.method), 405, "Method not allowed.")
    Database.with_connection { |db| require_session(db) }
    raise DomainError.new(404, "API route not found.")
  end

  private

  def calendar_feed_organizer
    Database.with_connection do |db|
      id = require_session(db).fetch("id")
      row = CircleStore.new(db).membership(params[:id], id)
      require!(row["role"] == "organizer", 403, "Only organizers can manage the circle.")
      id
    end
  end

  def with_public_distro(db)
    workspace = CircleStore.new(db).load_workspace(params[:circle])
    require!(workspace, 404, "Distro not found.")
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
    allowed = setup ? %w[code handle name password circleName timeZone] : %w[code handle name password]
    require!((input.keys - allowed).empty?, 400, "Unexpected account fields.")
    name = text(input["name"], 60, "Display name", required: true)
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
      id = accounts.create(handle, name, hash)
      selected = if setup
        circles.create(id, { "name" => input["circleName"], "timeZone" => input["timeZone"] })
      else
        circles.use_invite(invite, id)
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
      yield store, row, id, accounts, db
    end
  end
end
