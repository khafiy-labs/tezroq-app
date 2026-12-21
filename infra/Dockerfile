FROM scratch
COPY --chmod=0644 ca-certificates.crt /ca-certificates.crt
ENV SSL_CERT_FILE=/ca-certificates.crt
COPY --chmod=0755 api worker migrate /
USER 65532:65532
