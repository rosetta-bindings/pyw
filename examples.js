// Example cells for the dropdown.
export const examples = {
  "Lines & legend": `import numpy as np
import matplotlib.pyplot as plt

x = np.linspace(0, 2 * np.pi, 200)
plt.plot(x, np.sin(x), label=r"$\\sin(x)$")
plt.plot(x, np.cos(x), "r--", label=r"$\\cos(x)$")
plt.title("Trigonometry")
plt.xlabel("x [rad]")
plt.grid(True)
plt.legend()`,
  "numpy basics": `import numpy as np

a = np.arange(12).reshape(3, 4)
print(a)
print("sum over rows:", a.sum(axis=0))
print("mean:", a.mean(), " std:", round(a.std(), 4))
b = a * 0.5 + 1
b[b > 4] = 0
print(b)
A = np.array([[3., 1.], [1., 2.]])
print("solve:", np.linalg.solve(A, [9, 8]))
A @ np.linalg.inv(A)`,
  "Subplots gallery": `import numpy as np
import matplotlib.pyplot as plt

rng = np.random.default_rng(0)
fig, axs = plt.subplots(2, 2, figsize=(9, 7))
x, y = rng.normal(size=300), rng.normal(size=300)
sc = axs[0, 0].scatter(x, y, c=x * y, cmap="plasma", s=12)
axs[0, 0].set_title("scatter")
fig.colorbar(sc, ax=axs[0, 0])
axs[0, 1].bar(["A", "B", "C", "D"], [3, 7, 2, 5], color=["C0", "C1", "C2", "C3"])
axs[0, 1].set_title("bar")
axs[1, 0].hist(rng.normal(size=2000), bins=40, edgecolor="k", alpha=0.7)
axs[1, 0].set_title("hist")
X, Y = np.meshgrid(np.linspace(-3, 3, 80), np.linspace(-3, 3, 80))
Z = np.sin(X) * np.cos(Y)
im = axs[1, 1].imshow(Z, extent=[-3, 3, -3, 3], origin="lower", cmap="RdBu")
axs[1, 1].set_title("imshow")
fig.colorbar(im, ax=axs[1, 1])
fig.suptitle("pyw gallery")
plt.tight_layout()`,
  "Curve fit": `import numpy as np
import matplotlib.pyplot as plt

rng = np.random.default_rng(42)
x = np.linspace(0, 10, 40)
y = 0.5 * x**2 - 3 * x + 2 + rng.normal(0, 3, x.size)
coef = np.polyfit(x, y, 2)
print("fitted coefficients:", np.round(coef, 3))
xx = np.linspace(0, 10, 200)
plt.scatter(x, y, label="data", color="k", s=15)
plt.plot(xx, np.polyval(coef, xx), "C1", lw=2, label="quadratic fit")
plt.legend()
plt.title("np.polyfit")`,
  "Contours": `import numpy as np
import matplotlib.pyplot as plt

x = np.linspace(-2, 2, 120)
X, Y = np.meshgrid(x, x)
Z = np.exp(-(X**2 + Y**2)) * np.cos(4 * X) + 0.1 * Y
plt.figure(figsize=(6, 5))
plt.contourf(X, Y, Z, levels=12, cmap="viridis")
plt.colorbar(label="z")
plt.title("contourf")`,
};
