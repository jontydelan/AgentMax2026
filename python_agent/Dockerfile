FROM python:3.11-slim

WORKDIR /app

COPY python_agent/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY python_agent/ ./python_agent/
COPY public/assets/aistudio/ ./public/assets/aistudio/

ENV PYTHON_AGENT_PORT=8001
ENV FINEDGE_ASSETS_DIR=/app/public/assets/aistudio
EXPOSE 8001

CMD ["uvicorn", "app:app", "--app-dir", "python_agent", "--host", "0.0.0.0", "--port", "8001"]
