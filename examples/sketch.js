function setup() {
  createCanvas(800, 500);
  background(20);
}

function draw() {
  noStroke();
  fill(20, 20, 22, 30);
  rect(0, 0, width, height);

  const t = millis() * 0.001;
  const x = width  / 2 + Math.cos(t * 0.9) * (width  * 0.35);
  const y = height / 2 + Math.sin(t * 1.4) * (height * 0.35);

  noFill();
  stroke(255, 200, 80);
  strokeWeight(2);
  circle(x, y, 60 + Math.sin(t * 3) * 20);

  stroke(255, 80, 120);
  line(mouseX, 0, mouseX, height);
  line(0, mouseY, width, mouseY);
}
