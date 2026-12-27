package main

import (
	"log"
	"net/http"
)

func main() {
	http.HandleFunc("/chat", chat)
	log.Fatal(http.ListenAndServe(":8080", nil))
}
