package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Sink.Doc;
import com.cortad.okhttp.CortadInterceptor;
import java.io.BufferedReader;
import java.io.FileInputStream;
import java.io.InputStreamReader;
import java.net.http.HttpClient;
import java.net.http.HttpResponse;
import java.net.http.HttpResponse.BodyHandlers;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.util.List;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Model calls over HTTP/2, which java.net.http and OkHttp negotiate with a provider over TLS: a Node
 * server answers on h2 alone, with a certificate keytool made for this run that the clients trust.
 */
class Http2Test {
    private static final String PASSWORD = "cortad-test";
    // Answers a chat completion as OpenAI does, whole or streamed, and refuses anything but HTTP/2.
    private static final String SERVER = """
            const http2 = require("node:http2");
            const fs = require("node:fs");
            const server = http2.createSecureServer({ pfx: fs.readFileSync(process.argv[1]), passphrase: process.argv[2] }, (req, res) => {
              let body = "";
              req.on("data", (c) => (body += c));
              req.on("end", () => {
                if (JSON.parse(body).stream) {
                  res.writeHead(200, { "content-type": "text/event-stream" });
                  res.write(process.argv[3]);
                  res.end(process.argv[4]);
                } else {
                  res.writeHead(200, { "content-type": "application/json" });
                  res.end(process.argv[5]);
                }
              });
            });
            server.listen(0, "127.0.0.1", () => console.log(server.address().port));
            """;

    private static Process node;
    private static String base;
    private static SSLContext tls;
    private static X509TrustManager trust;
    private Sink sink;

    @BeforeAll
    static void serve() throws Exception {
        Path dir = Files.createTempDirectory("cortad-h2");
        Path store = dir.resolve("server.p12");
        String keytool = Path.of(System.getProperty("java.home"), "bin", "keytool").toString();
        // AES and SHA-256 inside the keystore whatever the JDK's default, so Node's OpenSSL reads it.
        Process made = new ProcessBuilder(keytool, "-J-Dkeystore.pkcs12.certProtectionAlgorithm=PBEWithHmacSHA256AndAES_256",
                "-J-Dkeystore.pkcs12.keyProtectionAlgorithm=PBEWithHmacSHA256AndAES_256", "-J-Dkeystore.pkcs12.macAlgorithm=HmacPBESHA256",
                "-genkeypair", "-alias", "server", "-keyalg", "EC", "-dname", "CN=localhost",
                "-ext", "SAN=ip:127.0.0.1", "-validity", "1", "-storetype", "PKCS12", "-keystore", store.toString(),
                "-storepass", PASSWORD, "-keypass", PASSWORD).redirectErrorStream(true).start();
        assertEquals(0, made.waitFor(), new String(made.getInputStream().readAllBytes(), StandardCharsets.UTF_8));
        KeyStore keys = KeyStore.getInstance("PKCS12");
        try (FileInputStream in = new FileInputStream(store.toFile())) {
            keys.load(in, PASSWORD.toCharArray());
        }
        TrustManagerFactory trusted = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        trusted.init(keys);
        trust = (X509TrustManager) trusted.getTrustManagers()[0];
        tls = SSLContext.getInstance("TLS");
        tls.init(null, new javax.net.ssl.TrustManager[] {trust}, null);
        node = new ProcessBuilder("node", "-e", SERVER, store.toString(), PASSWORD, Model.EVENTS, Model.END, Model.ANSWER)
                .redirectError(ProcessBuilder.Redirect.INHERIT).start();
        base = "https://127.0.0.1:" + new BufferedReader(new InputStreamReader(node.getInputStream(), StandardCharsets.UTF_8)).readLine().strip();
    }

    @AfterAll
    static void stopServing() {
        node.destroyForcibly();
    }

    @BeforeEach
    void start() throws Exception {
        sink = Sink.on();
    }

    @AfterEach
    void stop() {
        sink.close();
    }

    @Test
    void javaNetHttpOverHttp2IsOneTurnWithBothCallsWholeAndStreamed() throws Exception {
        HttpClient client = Cortad.watch(HttpClient.newBuilder().sslContext(tls).version(HttpClient.Version.HTTP_2).build());
        Requests.serving(new Incoming("member-42", null, null, null, null, "/chat"), 200, turn -> {
            for (String body : List.of(Requests.QUESTION, Requests.STREAMED)) {
                HttpResponse<String> response = client.send(Requests.chat(base, body), BodyHandlers.ofString());
                assertEquals(HttpClient.Version.HTTP_2, response.version());
                assertTrue(response.body().contains("Your claim"), response.body());
            }
        });
        read(sink.wait(1).get(0));
    }

    @Test
    void okHttpOverHttp2IsOneTurnWithBothCallsWholeAndStreamed() throws Exception {
        OkHttpClient client = new OkHttpClient.Builder().addInterceptor(new CortadInterceptor())
                .sslSocketFactory(tls.getSocketFactory(), trust).build();
        Requests.serving(new Incoming("member-42", null, null, null, null, "/chat"), 200, turn -> {
            for (String body : List.of(Requests.QUESTION, Requests.STREAMED)) {
                Request request = new Request.Builder().url(base + "/v1/chat/completions")
                        .post(RequestBody.create(body, MediaType.get("application/json"))).build();
                try (Response response = client.newCall(request).execute()) {
                    assertEquals(Protocol.HTTP_2, response.protocol());
                    assertTrue(response.body().string().contains("Your claim"));
                }
            }
        });
        read(sink.wait(1).get(0));
    }

    private static void read(Doc turn) {
        List<Doc> calls = turn.at("calls").items();
        assertEquals(2, calls.size(), turn.toString());
        assertTrue(calls.get(0).text("got").contains("\"content\":\"Your claim is open.\""), calls.get(0).toString());
        assertTrue(calls.get(1).text("got").contains("[DONE]"), calls.get(1).toString());
        assertTrue(calls.get(1).text("sent").contains("\"stream\":true"), calls.get(1).toString());
        assertEquals(Sink.digest("user", "member-42"), turn.text("user"));
    }
}
