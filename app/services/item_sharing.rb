class ItemSharing
  include Validation

  def initialize(data, member_id, lender_active: nil)
    @data = data
    @member_id = member_id
    @lender_active = lender_active
  end

  def loan(record)
    @data.fetch("loans", {})[record.fetch("id")]
  end

  def summary(record)
    current = loan(record)
    { count: current ? 1 : 0, total: 1, mine: current && current["borrower"] == @member_id ? 1 : 0,
      loan: current }
  end

  def lender?(record) = record.fetch("author") == @member_id

  def can_return?(record, current)
    !current.nil? && (lender?(record) || current.fetch("borrower") == @member_id)
  end

  def checkout(record, input)
    require!(input.keys.sort == %w[id operation], 400, "Choose an item to borrow.")
    require!(!lender?(record), 400, "You cannot borrow your own item.")
    require!(@lender_active&.call(record.fetch("author")), 409,
      "The lender is no longer a member of this circle. This item cannot be borrowed.")
    require!(!loan(record), 409, "This item is already checked out. Refresh to see its availability.")
    current = { "id" => SecureRandom.uuid, "borrower" => @member_id, "checkedOutAt" => Time.now.utc.iso8601(3) }
    (@data["loans"] ||= {})[record.fetch("id")] = current
    { loanId: current.fetch("id") }
  end

  def return_item(record, input)
    require!(input.keys.sort == %w[id loanId operation], 400, "Choose the current loan to return.")
    current = loan(record)
    require!(current && current.fetch("id") == input["loanId"], 409,
      "This loan is no longer active. Refresh to see the current availability.")
    require!(can_return?(record, current),
      403, "Only the lender or borrower can mark this item returned.")
    @data.fetch("loans").delete(record.fetch("id"))
    nil
  end
end
