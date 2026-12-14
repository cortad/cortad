require_relative "text"

module Cortad
  # What identify said of each person, laid on their turns as traits: plain values only, each bounded,
  # and sent unmasked, since the app chose them to say who the person is. Each call's traits are laid over
  # the ones before.
  # ponytail: the table holds the MOST_PEOPLE people identified last; the least recent goes first.
  module Traits
    MOST_PEOPLE = 10_000
    MOST_VALUE = 1024

    @lock = Mutex.new
    @people = {}

    class << self
      def keep(user, traits)
        plain = traits.each_with_object({}) do |(key, value), kept|
          kept[text(key)] = plain(value) unless value.is_a?(Float) && !value.finite?
        end
        @lock.synchronize do
          was = @people.delete(user) || {}
          @people.shift while @people.size >= MOST_PEOPLE
          @people[user] = was.merge(plain)
        end
      end

      def for(user) = @lock.synchronize { @people[user] }

      def clear = @lock.synchronize { @people = {} }

      private

      # Strings, numbers and booleans as they are, anything else as its text.
      def plain(value)
        case value
        when Integer, Float, true, false, nil then value
        else text(value)
        end
      end

      # Cut, and as UTF-8 so JSON can carry it: no mask reads a trait on the way out.
      def text(value) = Text.utf8(value.to_s[0, MOST_VALUE])
    end
  end
end
