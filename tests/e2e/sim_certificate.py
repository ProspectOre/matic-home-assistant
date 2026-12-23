"""The certificate a simulated robot presents."""

from __future__ import annotations

import datetime
import hashlib
from dataclasses import dataclass

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID, ObjectIdentifier

ROLE_OID = ObjectIdentifier("2.5.4.72")


@dataclass(slots=True)
class RobotCertificate:
    """A generated CA and ``robot_server`` leaf for one simulator."""

    ca_pem: bytes
    leaf_pem: bytes
    key_pem: bytes
    leaf_der: bytes

    @property
    def fingerprint(self) -> str:
        return hashlib.sha256(self.leaf_der).hexdigest()


def make_robot_certificate(
    *, hostname: str, serial_number: str, role: str = "robot_server"
) -> RobotCertificate:
    """Issue a robot certificate shaped like Matic's DirectoryName SAN."""
    now = datetime.datetime.now(datetime.UTC)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name(
        [x509.NameAttribute(NameOID.COMMON_NAME, f"Simulated CA {serial_number}")]
    )
    ca = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .sign(ca_key, hashes.SHA256())
    )
    leaf_key = ec.generate_private_key(ec.SECP256R1())
    directory_name = x509.Name(
        [
            x509.NameAttribute(NameOID.COMMON_NAME, hostname),
            x509.NameAttribute(NameOID.SERIAL_NUMBER, serial_number),
            x509.NameAttribute(ROLE_OID, role),
        ]
    )
    leaf = (
        x509.CertificateBuilder()
        .subject_name(directory_name)
        .issuer_name(ca_name)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.DirectoryName(directory_name)]),
            critical=False,
        )
        .sign(ca_key, hashes.SHA256())
    )
    return RobotCertificate(
        ca_pem=ca.public_bytes(serialization.Encoding.PEM),
        leaf_pem=leaf.public_bytes(serialization.Encoding.PEM),
        key_pem=leaf_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ),
        leaf_der=leaf.public_bytes(serialization.Encoding.DER),
    )
