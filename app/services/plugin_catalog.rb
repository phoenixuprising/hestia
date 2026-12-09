module PluginCatalog
  TYPES = %w[text textarea date time number money url choice].freeze
  WORKFLOWS = %w[list signup slots pledge lending distro].freeze
  TONES = %w[peach mint gold sage lavender blue].freeze
  ICONS = %w[meal calendar pot notebook heart car message box hand leaf].freeze
  RESERVED = { "date" => "date", "endDate" => "date", "time" => "time",
    "capacity" => "number", "goal" => "money", "place" => "text" }.freeze
  REQUIRED = { "signup" => %w[capacity], "slots" => %w[date endDate], "pledge" => %w[goal] }.freeze

  module_function

  def prepare!
    builtin = JSON.parse(Rails.root.join("web/common/builtins.json").read)
    directory = ENV.fetch("PLUGIN_DIR", Rails.root.join("plugins").to_s)
    installed = Dir.glob(File.join(directory, "*.json")).sort.filter_map do |path|
      next unless File.file?(path) && !path.end_with?(".example.json")

      plugin = JSON.parse(File.read(path))
      next if plugin.is_a?(Hash) && plugin["workflow"] == "chat"

      plugin
    end
    @plugins = (builtin + installed).each_with_index.map do |plugin, index|
      validate!(plugin)
      plugin.merge("defaultEnabled" => index < builtin.size && plugin.fetch("defaultEnabled", true))
    end
    @by_id = @plugins.index_by { |plugin| plugin.fetch("id") }
    raise ArgumentError, "Duplicate plugin ID." unless @by_id.size == @plugins.size
  end

  def all = @plugins
  def find(id) = @by_id[id]

  def validate!(plugin)
    unless plugin.is_a?(Hash) && plugin["id"].is_a?(String) && /\A[a-z][a-z0-9-]{1,39}\z/.match?(plugin["id"])
      raise ArgumentError, "Plugin ID must be a lowercase slug of 2–40 characters."
    end
    { "name" => 40, "singular" => 40, "about" => 240 }.each do |key, limit|
      raise ArgumentError, "Invalid plugin #{key}." unless label?(plugin[key], limit)
    end
    workflow = plugin["workflow"]
    unless WORKFLOWS.include?(workflow) && TONES.include?(plugin["tone"]) && ICONS.include?(plugin["icon"])
      raise ArgumentError, "Unknown plugin workflow, color, or icon."
    end
    if (REQUIRED.key?(workflow) || workflow == "lending") && !label?(plugin["action"], 40)
      raise ArgumentError, "This workflow requires an action label."
    end
    fields = plugin["fields"]
    unless fields.is_a?(Array) && fields.size <= 12 && (!%w[chat distro].include?(workflow) || fields.empty?)
      raise ArgumentError, "Invalid custom fields."
    end
    fields.each { |field| validate_field!(field) }
    indexed = fields.index_by { |field| field.fetch("id") }
    raise ArgumentError, "Duplicate custom field." unless indexed.size == fields.size
    REQUIRED.fetch(workflow, []).each do |id|
      raise ArgumentError, "The #{workflow} workflow needs a required #{id} field." unless indexed[id]&.fetch("required", false)
    end
    return unless plugin["actionBy"]

    variant = plugin["actionBy"]
    choice = indexed[variant["field"]] if variant.is_a?(Hash)
    unless choice && choice["type"] == "choice" && choice["options"].include?(variant["value"]) && label?(variant["label"], 40)
      raise ArgumentError, "Invalid conditional action label."
    end
  end

  def validate_field!(field)
    unless field.is_a?(Hash) && field["id"].is_a?(String) && /\A[a-z][A-Za-z0-9]{0,29}\z/.match?(field["id"]) &&
        !%w[constructor prototype].include?(field["id"]) && TYPES.include?(field["type"]) && label?(field["label"], 80) &&
        (!field.key?("required") || Validation.boolean?(field["required"])) &&
        (!field.key?("hint") || (field["hint"].is_a?(String) && Validation.length(field["hint"]) <= 200))
      raise ArgumentError, "Invalid plugin field."
    end
    id, type = field.values_at("id", "type")
    raise ArgumentError, "Invalid type for the #{id} field." if RESERVED.fetch(id, type) != type
    if type == "choice"
      options = field["options"]
      unless options.is_a?(Array) && (1..12).cover?(options.size) && options.uniq.size == options.size &&
          options.all? { |option| label?(option, 80) }
        raise ArgumentError, "A choice needs one to twelve distinct options."
      end
    end
    return unless field.key?("initial")

    initial = field["initial"]
    unless type == "number" && initial.is_a?(Integer) && (1..1_000).cover?(initial)
      raise ArgumentError, "Invalid field default."
    end
  end

  def label?(value, max)
    value.is_a?(String) && !value.strip.empty? && Validation.length(value) <= max
  end
end
