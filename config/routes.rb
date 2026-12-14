Rails.application.routes.draw do
  uuid = /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/
  circle_id = /(?:#{uuid}|sample-#{uuid})/
  activity_id = /(?:#{uuid}|[a-z0-9]+(?:-[a-z0-9]+)*)/
  meal = /#{uuid}\.\d{1,9}/
  month = /\d{4}-(0[1-9]|1[0-2])/
  scope controller: :pages, format: false do
    get "user-settings", action: :show, defaults: { page: "user-settings" }
    get "public", action: :show, defaults: { page: "public" }
    get "public/calendar", action: :show, defaults: { page: "public-calendar" }
    get "public/listings/:id", action: :show, defaults: { page: "public-listing" }, constraints: { id: uuid }

    scope "public/distros/:circleId/:entryId", constraints: { circleId: circle_id, entryId: uuid }, defaults: { page: "public-distro" } do
      get "", action: :show
      get "meals/:target", action: :show, constraints: { target: meal }
      get "calendar(/:target)", action: :show, defaults: { calendar: true }, constraints: { target: month }
    end

    scope "circles/:circleId", constraints: { circleId: circle_id } do
      get "", action: :show, defaults: { page: "overview" }
      %w[board calendar directory members privacy distros].each do |page|
        get page, action: :show, defaults: { page: page }
      end
      get "activities/:id", action: :show, defaults: { page: "activity" }, constraints: { id: activity_id }
      get "utilities/:id", action: :show, defaults: { page: "utility" }, constraints: { id: /[a-z0-9-]+/ }
      scope "distros/:entryId", constraints: { entryId: uuid }, defaults: { page: "distros" } do
        get "", action: :show
        get "meals/:target", action: :show, constraints: { target: meal }
        get "calendar(/:target)", action: :show, defaults: { calendar: true }, constraints: { target: month }
      end
    end
  end

  scope "/api", controller: :api, defaults: { format: :json } do
    get "session", action: :show_session
    get "public-distros/:circle/:distro", action: :public_distro
    post "public-distros/:circle/:distro", action: :change_public_distro
    get "public-listings", action: :public_listings
    get "public-listings/:key", action: :public_listing
    post "setup", action: :setup
    post "login", action: :login
    post "register", action: :register
    post "profile", action: :profile
    post "logout", action: :logout
    post "accept-invite", action: :accept_invite
    post "circles", action: :create_circle
    get "circles/:id", action: :show_circle
    get "circles/:id/distros/:distro", action: :circle_distro
    post "circles/:id/calendar-feeds/preview", action: :preview_calendar_feed
    post "circles/:id/calendar-feeds", action: :create_calendar_feed
    get "circles/:id/calendar-feeds/:key", action: :calendar_feed_details
    post "circles/:id/calendar-feeds/:key/refresh", action: :refresh_calendar_feed
    post "circles/:id/calendar-feeds/:key/edit", action: :edit_calendar_feed
    post "circles/:id/calendar-feeds/:key/remove", action: :remove_calendar_feed
    post "circles/:id/change", action: :change_circle
    post "circles/:id/save-activity", action: :save_activity
    post "circles/:id/publish/:key", action: :publish
    post "circles/:id/unpublish/:key", action: :unpublish
    post "circles/:id/settings", action: :settings
    post "circles/:id/invite", action: :invite
    post "circles/:id/revoke-invite/:key", action: :revoke_invite
    post "circles/:id/remove-member/:key", action: :remove_member
    match "*path", via: :all, action: :missing
  end
end
