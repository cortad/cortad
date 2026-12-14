package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Sink.Doc;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse.BodyHandlers;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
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
    void traitsOfAnyShapeGoAsGivenAndTheAppCannotChangeThemAfterwards() throws Exception {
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
        assertEquals("{\"plan\":\"pro\",\"seats\":4,\"beta\":true,\"unit\":\"DAYS\",\"emails\":[\"ana@example.com\"],"
                + "\"set\":[\"ana@example.com\"],\"array\":[\"ana@example.com\"],\"numbers\":[1,2],"
                + "\"optional\":\"ana@example.com\",\"nested\":{\"contact\":[\"ana@example.com\"]},\"broken\":\"[redacted:text]\"}",
                turn.at("traits").toString());
        assertFalse(turn.at("properties").present(), turn.toString());
    }

    @Test
    void whatWasSaidIsMaskedBesideTheTraits() throws Exception {
        Doc turn = serve(t -> {
            Cortad.identify("member-6", Map.of("email", "ana@example.com"));
            Requests.ask(Requests.client(), model.url(), "{\"model\":\"gpt-test\",\"messages\":[{\"role\":\"user\",\"content\":\"I am ana@example.com\"}]}");
        });
        assertEquals("ana@example.com", turn.at("traits").text("email"));
        assertFalse(turn.at("calls").at(0).text("sent").contains("ana@example.com"), turn.toString());
    }

    /** The runtime has no properties of its own, so the cases that give some are Node's and Python's. */
    @Test
    void eachCaseInTestFixturesTraitsJsonLeavesAsGiven() throws Exception {
        List<?> cases = (List<?>) Json.parse(Files.readString(Path.of("..", "..", "test", "fixtures", "traits.json")));
        int ran = 0;
        for (Object item : cases) {
            Map<?, ?> c = (Map<?, ?>) item;
            if (c.containsKey("properties")) {
                continue;
            }
            String person = "fixture-" + ran;
            Requests.serving(new Incoming(null, null, null, null, null, "/chat"), 200, t -> {
                for (Object given : (List<?>) c.get("identify")) {
                    Cortad.identify(person, given((Map<?, ?>) given));
                }
                Requests.ask(Requests.client(), model.url(), Requests.QUESTION);
            });
            ran++;
            Doc turn = sink.wait(ran).get(ran - 1);
            assertEquals(c.get("traits"), Json.parse(turn.at("traits").toString()), (String) c.get("case"));
        }
        assertTrue(ran >= 3, ran + " cases ran");
    }

    /** The fixture's traits as an app would hand them over: numbers and booleans as Java's own. */
    private static Map<String, Object> given(Map<?, ?> traits) {
        Map<String, Object> out = new LinkedHashMap<>();
        traits.forEach((name, value) -> out.put((String) name, value instanceof Json.Raw raw ? literal(raw.text()) : value));
        return out;
    }

    private static Object literal(String text) {
        return switch (text) {
            case "true", "false" -> Boolean.valueOf(text);
            case "null" -> null;
            default -> Long.valueOf(text);
        };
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
