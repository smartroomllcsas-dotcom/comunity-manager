// A-4: política de contraseñas para cuentas locales. Solo se aplica al CREAR
// o CAMBIAR una contraseña — las existentes siguen siendo válidas al hacer login.

const MIN_LENGTH = 10;
const MAX_LENGTH = 128;

// Top de contraseñas filtradas (es/en) que cumplen 10+ chars o se alcanzan con
// sufijos triviales. Comparación en minúsculas.
const COMMON_PASSWORDS = new Set([
  "1234567890", "12345678910", "0123456789", "9876543210", "1234512345",
  "qwertyuiop", "qwerty1234", "qwerty12345", "asdfghjkl1", "zxcvbnm123",
  "password123", "password1234", "contraseña1", "contrasena1", "password12",
  "1q2w3e4r5t", "1qaz2wsx3edc", "abcd123456", "abc1234567", "a123456789",
  "iloveyou123", "welcome123", "admin123456", "administrador", "colombia123",
  "medellin123", "futbol12345", "superman123", "spiderman123", "minecraft123",
  "tequieromucho", "teamomucho1", "1234567890a", "123456789a", "123123123123",
]);

export function validatePassword(password: string, email?: string): { ok: true } | { ok: false; error: string } {
  if (password.length < MIN_LENGTH) {
    return { ok: false, error: `La contraseña debe tener al menos ${MIN_LENGTH} caracteres` };
  }
  if (password.length > MAX_LENGTH) {
    return { ok: false, error: `La contraseña no puede superar ${MAX_LENGTH} caracteres` };
  }
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) {
    return { ok: false, error: "Esa contraseña es demasiado común. Elige otra." };
  }
  if (/^(.)\1+$/.test(password)) {
    return { ok: false, error: "La contraseña no puede ser un solo carácter repetido" };
  }
  if (email) {
    const local = email.toLowerCase().split("@")[0];
    if (local.length >= 4 && lower.includes(local)) {
      return { ok: false, error: "La contraseña no puede contener tu correo" };
    }
  }
  return { ok: true };
}
