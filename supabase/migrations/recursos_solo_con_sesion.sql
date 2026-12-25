-- Los links de pago de My Resources se podían leer y cambiar sin iniciar sesión
alter policy recursos_all on public.recursos to authenticated;
