require_relative "test_helper"

class MatchTest < Minitest::Test
  def test_paths_are_decided_as_node_decides_them
    cases = JSON.parse(File.read(File.expand_path("../../test/fixtures/paths.json", __dir__)))
    refute_empty cases
    cases.each do |c|
      got = c["method"] == "POST" && Cortad::Match.model?(c["path"], c["host"])
      assert_equal !c["api"].nil?, got, "#{c['method']} #{c['host']}#{c['path']}"
    end
  end
end
