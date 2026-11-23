FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOST=0.0.0.0 \
    PORT=8000

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    g++ \
    fonts-dejavu-core \
    fonts-liberation \
    fonts-crosextra-carlito \
    libglib2.0-0 \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

RUN g++ -O3 -std=c++17 solvers/nonogram_solver.cpp -o solvers/nonogram_solver \
    && g++ -O3 -std=c++17 solvers/killer_sudoku_solver.cpp -o solvers/killer_sudoku_solver

EXPOSE 8000

CMD ["python", "app.py"]
