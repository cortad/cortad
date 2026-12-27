package com.cortad.okhttp;

import com.cortad.Exchange;
import java.io.IOException;
import okhttp3.HttpUrl;
import okhttp3.Interceptor;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Watches what an OkHttp client sends: add it with {@code addInterceptor}. A model call's request and
 * response are copied as they cross; the app reads the provider's response byte for byte.
 *
 * <p>An asynchronous call runs on OkHttp's own threads, so it joins the request it was made in only if
 * the dispatcher's executor is {@code Cortad.carry(...)}.
 */
public final class CortadInterceptor implements Interceptor {
    @Override
    public Response intercept(Chain chain) throws IOException {
        Request request = chain.request();
        Exchange exchange = Exchange.begin(request.method(), authority(request.url()), request.url().encodedPath());
        if (exchange == null) {
            return chain.proceed(request);
        }
        RequestBody body = request.body();
        Request sent = exchange.keepsBytes() && body != null
                ? request.newBuilder().method(request.method(), new TappedRequestBody(body, exchange)).build()
                : request;
        Response response;
        try {
            response = chain.proceed(sent);
        } catch (IOException | RuntimeException e) {
            exchange.failed(e.getClass().getSimpleName(), e.getMessage());
            throw e;
        }
        exchange.responded(response.code(), response.header("Content-Type"), response.header("Content-Encoding"));
        ResponseBody responseBody = response.body();
        if (!exchange.keepsBytes() || responseBody == null) {
            exchange.ended();
            return response;
        }
        return response.newBuilder().body(new TappedResponseBody(responseBody, exchange)).build();
    }

    private static String authority(HttpUrl url) {
        String host = url.host().contains(":") ? "[" + url.host() + "]" : url.host();
        return url.port() == HttpUrl.defaultPort(url.scheme()) ? host : host + ":" + url.port();
    }
}
