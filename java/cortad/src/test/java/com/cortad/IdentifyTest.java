package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import com.cortad.Sink.Doc;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse.BodyHandlers;
import java.net.URI;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class IdentifyTest {
    private Sink sink;
    private Model model;

    @BeforeEach
    void start() throws Exception {
        sink = Sink.on();
        model = new Model();
    }

    @AfterEach
    void stop() {
        model.close();
        sink.close();
    }

    private Doc serve(Requests.Body body) throws Exception {
        Requests.serving(new Incoming(null, null, null, null, null, "/chat"), 200, body);
        return sink.wait(1).get(0);
    }

    @Test
    void traitsOfAnyShapeAreMaskedLikeTheRestAndTheAppCannotChangeThemAfterwards() throws Exception {
        List<String> emails = new ArrayList<>(List.of("ana@example.com"));
        Set<String> set = new LinkedHashSet<>(List.of("ana@example.com"));
        Map<String, Object> traits = new LinkedHashMap<>();
        traits.put("plan", "pro");
        traits.put("seats", 4);
        traits.put("beta", true);
        traits.put("unit", TimeUnit.DAYS);
        traits.put("emails", emails);
        traits.put("set", set);
        traits.put("array", new String[] {"ana@example.com"});
        traits.put("numbers", new int[] {1, 2});
        traits.put("optional", Optional.of("ana@example.com"));
        traits.put("nested", Map.of("contact", List.of("ana@example.com")));
        traits.put("broken", new Object() {
            @Override
            public String toString() {
                throw new IllegalStateException("the app's own bug");
            }
        });
        Doc turn = serve(t -> {
            Cortad.identify("ana", traits);
            emails.add("late@example.com");
            Requests.ask(Requests.client(), model.url(), Requests.QUESTION);
        });
        assertEquals("{\"plan\":\"pro\",\"seats\":4,\"beta\":true,\"unit\":\"DAYS\",\"emails\":[\"[redacted:email]\"],"
                + "\"set\":[\"[redacted:email]\"],\"array\":[\"[redacted:email]\"],\"numbers\":[1,2],"
                + "\"optional\":\"[redacted:email]\",\"nested\":{\"contact\":[\"[redacted:email]\"]},\"broken\":\"[redacted:text]\"}",
                turn.at("properties").toString());
        assertFalse(turn.toString().contains("example.com"), turn.toString());
    }

    @Test
    void aStepsPathIsMaskedLikeEveryOtherString() throws Exception {
        HttpClient client = Requests.client();
        Doc turn = serve(t -> {
            client.send(HttpRequest.newBuilder(URI.create(model.url() + "/customers/ana@example.com/orders")).build(), BodyHandlers.discarding());
            Requests.ask(client, model.url(), Requests.QUESTION);
        });
        assertEquals("/customers/[redacted:email]/orders", turn.at("steps").at(0).text("path"), turn.toString());
    }
}
