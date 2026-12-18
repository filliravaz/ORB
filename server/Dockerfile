FROM golang:1.23-alpine AS builder
WORKDIR /app
COPY go.mod ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -o /orb-server .

FROM alpine:latest
WORKDIR /app
COPY --from=builder /orb-server /app/orb-server
EXPOSE 8080
CMD ["/app/orb-server"]
