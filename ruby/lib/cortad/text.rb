module Cortad
  module Text
    module_function

    # Bytes as text the JSON encoder accepts: invalid sequences become the replacement character.
    def utf8(string)
      string.dup.force_encoding(Encoding::UTF_8).scrub("�")
    end
  end
end
