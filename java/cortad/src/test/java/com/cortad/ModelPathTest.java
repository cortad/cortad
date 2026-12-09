package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;

class ModelPathTest {
    @Test
    void pathsAreDecidedAsNodeDecidesThem() throws Exception {
        Path fixture = Path.of("..", "..", "test", "fixtures", "paths.json");
        List<Sink.Doc> cases = new Sink.Doc(Json.parse(Files.readString(fixture))).items();
        assertFalse(cases.isEmpty());
        for (Sink.Doc c : cases) {
            boolean modelCall = ModelPath.isModel(c.text("method"), c.text("path"), c.text("host"));
            assertEquals(c.at("api").present(), modelCall, c.toString());
        }
    }
}
