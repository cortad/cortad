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

  def test_bodies_are_read_as_node_reads_them
    cases = JSON.parse(File.read(File.expand_path("../../test/fixtures/bodies.json", __dir__)))
    refute_empty cases
    cases.each { assert_equal _1["model"], Cortad::Match.model_body?(_1["path"], _1["body"]), "#{_1['path']} #{_1['body']}" }
  end
end
