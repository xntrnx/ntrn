-- Reemplazar o borrar un archivo del almacenamiento exige también permiso de
-- lectura sobre él. El administrador ya podía leer los buckets privados; esto
-- agrega el de fotografías.
create policy "obras: admin lee" on storage.objects for select to authenticated
  using (bucket_id = 'obras' and public.is_admin());
