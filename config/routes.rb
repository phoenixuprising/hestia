Rails.application.routes.draw do
  get "distros", to: redirect("/#/distros")
  get "distros/:slug", to: redirect("/#/distros/%{slug}"), constraints: { slug: /[a-z0-9]+(?:-[a-z0-9]+)*/ }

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
    post "account-encryption-key", action: :account_encryption_key
    post "logout", action: :logout
    post "accept-invite", action: :accept_invite
    post "invite-keys", action: :invite_keys
    post "circles", action: :create_circle
    get "circles/:id", action: :show_circle
    post "circles/:id/change", action: :change_circle
    post "circles/:id/activity-key", action: :activity_key
    post "circles/:id/save-activity", action: :save_activity
    post "circles/:id/send-message", action: :send_message
    post "circles/:id/publish/:key", action: :publish
    post "circles/:id/unpublish/:key", action: :unpublish
    post "circles/:id/settings", action: :settings
    post "circles/:id/invite", action: :invite
    post "circles/:id/revoke-invite/:key", action: :revoke_invite
    post "circles/:id/remove-member/:key", action: :remove_member
    match "*path", via: :all, action: :missing
  end
end
