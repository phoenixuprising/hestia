class PagesController < ActionController::API
  def show
    route = request.path_parameters.slice(:page, :circleId, :id, :entryId, :calendar, :target)
    markup = File.read(Rails.public_path.join("index.html"))
    html = markup.sub('<div id="app">') do
      %(<div id="app" data-route="#{ERB::Util.html_escape(route.to_json)}">)
    end
    response.headers["Cache-Control"] = "no-store"
    render body: html, content_type: "text/html"
  end
end
