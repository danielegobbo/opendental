FROM mariadb:10.11

# Datasets extracted from the official Open Dental trial installer
# (TrialDownload-24-1-66.exe -> Release\Databases\{blank,demo}).
# They are MariaDB 10.5 MyISAM data directories, readable by 10.11.
COPY data/blank.tar.gz data/demo.tar.gz /tmp/od-data/

RUN mkdir -p /opt/opendental-data/blank /opt/opendental-data/demo \
 && tar -xzf /tmp/od-data/blank.tar.gz -C /opt/opendental-data/blank \
 && tar -xzf /tmp/od-data/demo.tar.gz  -C /opt/opendental-data/demo \
 && rm -rf /tmp/od-data \
 && chmod -R a+rX /opt/opendental-data
