FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
RUN groupadd --gid 10001 still \
    && useradd --uid 10001 --gid still --no-create-home still \
    && mkdir /data \
    && chown still:still /data

COPY --chown=still:still asl_review/ /app/asl_review/
COPY --chown=still:still web/ /app/web/
COPY --chown=still:still scripts/healthcheck_hosted.py /app/scripts/healthcheck_hosted.py

USER still
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python", "/app/scripts/healthcheck_hosted.py"]

ENTRYPOINT ["python", "-m", "asl_review.server"]
