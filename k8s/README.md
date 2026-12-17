# Menjalankan Ciomy Live di Kubernetes dengan Traefik

Jalankan perintah dari direktori utama hasil ekstraksi ZIP. Manifest utama ada di `k8s/ciomy-k8s-traefik.yaml`. Paket ini memakai Node.js 22, Ingress kelas `traefik`, HTTPS pada `websecure`, Service internal port 80, dan aplikasi port 3000. Aplikasi tetap menangani login, unggahan dan pembaruan langsung di path aslinya.

**Jika memindahkan instalasi aktif, baca bagian migrasi di bawah sebelum menyalakan pod.** Data operasional, sertifikat dan kredensial produksi tidak ikut dipindahkan oleh manifest.

## 1. Periksa cluster

```sh
kubectl config current-context
kubectl get nodes
kubectl get storageclass
kubectl get ingressclass
```

Gunakan cluster tujuan dengan penyimpanan persisten. PVC awal meminta 10 GiB. Jika tidak ada kelas penyimpanan default, isi `spec.storageClassName` pada PVC atau siapkan PV yang sesuai. Pastikan proses dengan UID dan GID 1000 dapat menulis volume. Sesuaikan kapasitas untuk ukuran data dan retensi backup.

**Jika Traefik sudah tersedia**, lewati instalasinya. Sesuaikan `ingressClassName` dan nama entrypoint bila berbeda. Pastikan provider Kubernetes Ingress aktif, port HTTPS menuju Traefik, dan pengaturan upload serta koneksi SSE sesuai beban aplikasi.

**Untuk instalasi Traefik baru** pada cluster yang menyediakan LoadBalancer, gunakan perintah berikut. Chart 43.3.0 memerlukan Kubernetes 1.30 atau lebih baru.

```sh
helm repo add traefik https://traefik.github.io/charts
helm repo update traefik
helm install traefik traefik/traefik --version 43.3.0 \
  --namespace traefik --create-namespace --skip-crds \
  -f k8s/helm/traefik-values.yaml
kubectl -n traefik get svc traefik
```

**Untuk VPS tanpa LoadBalancer**, pada perintah instalasi yang sama tambahkan `-f k8s/helm/vps-nodeport.yaml` setelah file nilai pertama. Jalankan instalasi sekali saja. Teruskan TCP 80 ke port 30080 dan TCP 443 ke 30443 pada node tujuan melalui pengaturan jaringan VPS atau penyeimbang beban. Arahkan DNS domain ke alamat publik yang melayani port 80 dan 443. Pastikan TLS berakhir di Traefik.

Konfigurasi Helm yang disertakan mengalihkan HTTP ke HTTPS, memberi waktu 180 detik untuk menerima request, dan mempertahankan aliran SSE. Pengaturan ini berlaku pada seluruh entrypoint Traefik yang dipasang. Manifest aplikasi hanya menggunakan HTTPS. Jika memakai Traefik bersama, koordinasikan pengaturan global dengan pengelola cluster.

## 2. Siapkan image dan domain

Ganti kedua contoh di bawah dengan domain dan registry Anda. Gunakan tag baru untuk setiap rilis. Utamakan registry privat karena image memuat data awal dan aset aplikasi.

```sh
DOMAIN='live.domain-anda.id'
IMAGE='registry.domain-anda.id/tim/live07:19.83.30-k8s.1'
docker build -t "$IMAGE" .
docker push "$IMAGE"
kubectl create namespace ciomy --dry-run=client -o yaml | kubectl apply -f -
```

Jika node memerlukan kredensial registry, siapkan Secret bertipe `kubernetes.io/dockerconfigjson` bernama `ciomy-registry` di namespace `ciomy` dengan akses tarik image. Aktifkan dua baris `imagePullSecrets` dan `- name: ciomy-registry` di manifest sebelum menjalankan skrip render.

## 3. Siapkan Secret aplikasi dan sertifikat

Buat file privat terpisah di luar proyek. File `.env` lama dapat tetap digunakan pada instalasi lama. Perintah salin ini untuk penyiapan pertama.

```sh
umask 077
mkdir -p "$HOME/.config/ciomy"
RUNTIME="$HOME/.config/ciomy/runtime.env"
cp -n k8s/runtime.env.example "$RUNTIME"
chmod 600 "$RUNTIME"
nano "$RUNTIME"
```

- Isi `CIOMY_FREE_STOCK_ACCESS_CODE` dengan kode akses gudang yang berlaku, maksimal 64 karakter. Gunakan kode unik untuk instalasi baru. Gunakan format `KEY=value` tanpa tanda kutip atau `export`.
- Untuk JSON lokal, biarkan semua baris `DB_*` sebagai komentar. Data tersimpan di volume.
- Untuk MySQL, isi `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, dan bila perlu `DB_PORT`. Alamat database harus dapat dijangkau dari pod. Gunakan jalur jaringan privat yang tepercaya. Jangan mengaktifkan `DB_PORT` sendirian.
- Jika kunci enkripsi ditentukan lewat environment di instalasi lama, gunakan nilai asli. Jangan membuat kunci pengganti untuk membaca data lama.
- Gunakan sertifikat dengan nama domain yang sesuai. Jika kedua Secret sudah tersedia, lewati pembuatannya. Jangan menaruh kunci TLS atau kata sandi dalam YAML atau image.

```sh
grep -Eq '^CIOMY_FREE_STOCK_ACCESS_CODE=[^[:space:]].*' "$RUNTIME" && \
  kubectl -n ciomy create secret generic ciomy-runtime --from-env-file="$RUNTIME"
kubectl -n ciomy create secret tls ciomy-tls \
  --cert=/lokasi/fullchain.pem --key=/lokasi/privkey.pem
kubectl -n ciomy get secret ciomy-runtime ciomy-tls
```

Traefik membaca Secret TLS di namespace aplikasi. Perbarui sertifikat sebelum kedaluwarsa atau gunakan pengelola sertifikat cluster yang menulis ke Secret yang sama.

## 4. Validasi dan deploy

```sh
sh k8s/render.sh "$DOMAIN" "$IMAGE" > ciomy-deploy.yaml
kubectl apply --dry-run=server --validate=strict -f ciomy-deploy.yaml
kubectl apply -f ciomy-deploy.yaml
kubectl -n ciomy rollout status deployment/ciomy-live --timeout=6m
kubectl -n ciomy get pods,pvc,svc,ingress
curl -fsS "https://$DOMAIN/api/health"
```

Periksa `ok`, `secure` dan `persistence.healthy` bernilai `true`. Pastikan `persistence.driver` sesuai pilihan, yaitu `json-file` atau `mysql`. Probe memeriksa status HTTP, sehingga kondisi penyimpanan perlu diperiksa dari isi respons juga. Uji login PIC, Host, dan Manager, buka laporan dan coba pratinjau CSV. Untuk instalasi baru, batasi akses saat penyiapan awal dan ganti password PIC bawaan sebelum membuka akses umum.

Server mempercayai header HTTPS dari proxy. Jangan publikasikan port 3000 secara langsung. Jika plugin jaringan mendukung NetworkPolicy dan Traefik menggunakan namespace `traefik` dengan label pod `app.kubernetes.io/name=traefik`, file opsional `k8s/ops/traefik-only.yaml` membatasi akses masuk ke aplikasi. Periksa label terlebih dahulu agar tidak memutus rute.

```sh
kubectl -n traefik get pods -l app.kubernetes.io/name=traefik
kubectl apply -f k8s/ops/traefik-only.yaml
```

## Migrasi dan pembaruan

- Pertahankan satu replika dan strategi `Recreate`. Ada jeda singkat saat pergantian pod. Aplikasi menulis file, menjalankan pekerjaan berkala, dan menyimpan sebagian status di memori. Hindari menjalankan penulis kedua terhadap data yang sama.
- Sebelum beralih, cadangkan database, direktori data privat beserta file tersembunyi dan kunci, serta konfigurasi yang berlaku. Hentikan penulisan di server lama sebelum membuat salinan final.
- Untuk migrasi JSON, siapkan volume berisi direktori `data/` dari instalasi lama sebelum pod pertama dimulai. Gunakan fasilitas pemulihan storage cluster atau pasang PVC pada pod pemindahan sementara. Direktori itu akan terlihat sebagai `/var/lib/ciomy/data`. File `state.json` harus berasal dari instalasi yang aktif.
- Untuk MySQL yang sudah berisi snapshot, gunakan kredensial dan kunci lama. Pulihkan kunci privat dari direktori data lama jika dahulu dibuat sebagai file. Hindari menyalin `state.json` yang lebih baru dari snapshot tanpa memeriksa isinya karena aplikasi dapat menyinkronkannya ke MySQL.
- Simpan salinan di luar volume. Backup terjadwal di `/var/lib/ciomy/backups` berada pada PVC yang sama. Menghapus namespace atau PVC dapat menghilangkan data. Untuk memperbarui aplikasi, ulangi build dan deploy dengan tag baru tanpa menghapus PVC. Setelah hanya mengubah Secret atau ConfigMap, jalankan `kubectl -n ciomy rollout restart deployment/ciomy-live`.
- Bila pod gagal, periksa `kubectl -n ciomy describe pod -l app.kubernetes.io/name=ciomy-live` dan `kubectl -n ciomy logs deployment/ciomy-live --tail=80`. Untuk respons 502 atau 503 periksa `kubectl -n ciomy get endpointslices` dan status readiness.

## Referensi

- [Traefik dan Kubernetes Ingress](https://doc.traefik.io/traefik/reference/routing-configuration/kubernetes/ingress/)
- [Pengaturan entrypoint Traefik](https://doc.traefik.io/traefik/reference/install-configuration/entrypoints/)
- [Deployment Kubernetes](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/)
- [PersistentVolumeClaim](https://kubernetes.io/docs/concepts/storage/persistent-volumes/)
